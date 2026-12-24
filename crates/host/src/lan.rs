//! Optional LAN-only MJPEG mirror and remote mouse events for the existing cabin WebView2.
//! Network/JPEG/GPU readback run off the WebView2 STA. No second web application is created.

use std::cell::Cell;
use std::io::{self, Read, Write};
use std::mem::ManuallyDrop;
use std::net::{IpAddr, Ipv4Addr, Shutdown, SocketAddrV4, TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use image::codecs::jpeg::JpegEncoder;
use windows::Win32::Graphics::Direct3D11::{
    D3D11_CPU_ACCESS_READ, D3D11_MAP_FLAG_DO_NOT_WAIT, D3D11_MAP_READ, D3D11_MAPPED_SUBRESOURCE, D3D11_TEXTURE2D_DESC,
    D3D11_USAGE_STAGING, ID3D11DeviceContext, ID3D11Texture2D,
};
use windows::Win32::Graphics::Dxgi::DXGI_ERROR_WAS_STILL_DRAWING;
use windows::Win32::Graphics::Imaging::{
    CLSID_WICImagingFactory, GUID_ContainerFormatJpeg, GUID_WICPixelFormat24bppBGR, GUID_WICPixelFormat32bppBGR,
    IWICBitmapSource, IWICImagingFactory, WICBitmapEncoderNoCache, WICBitmapInterpolationModeLinear,
};
use windows::Win32::System::Com::StructuredStorage::{CreateStreamOnHGlobal, GetHGlobalFromStream, PROPBAG2};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize, IStream,
    STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET,
};
use windows::Win32::System::Memory::{GlobalLock, GlobalUnlock};
use windows::Win32::System::Variant::{VARIANT, VARIANT_0, VARIANT_0_0, VARIANT_0_0_0, VT_R4};
use windows::core::{Interface as _, PWSTR, Result as WinResult, w};

use westplay_shared::cluster::{
    CLUSTER_HEIGHT, CLUSTER_WIDTH, MAX_MOBILE_ASPECT, MIN_MOBILE_ASPECT, clamp_mobile_aspect,
};

use crate::gpu::Gpu;

const PORT: u16 = 8765;
const FPS_INTERVAL: Duration = Duration::from_micros(16_667);
const CABIN_FPS_INTERVAL: Duration = Duration::from_micros(33_333);
const FPS_JITTER: Duration = Duration::from_micros(3_000);
const CABIN_JPEG_QUALITY: u8 = 75;
const CLUSTER_JPEG_QUALITY: u8 = 80;
const READBACK_TIMEOUT: Duration = Duration::from_millis(100);
const READBACK_RETRY: Duration = Duration::from_millis(2);
const FRAME_WIDTH: u32 = 1280;
const FRAME_HEIGHT: u32 = 720;
const MAX_VIEWERS: usize = 3;
const MAX_CLIENTS: usize = 20;
const MAX_TOUCH_BATCH: usize = 64;
const MAX_CLUSTER_COMMAND_BATCH: usize = 16;

#[derive(Clone, Copy, Debug)]
pub struct TapConfig {
    pub target_width: u32,
    pub target_height: u32,
    pub jpeg_quality: u8,
    pub frame_interval: Duration,
    pub label: &'static str,
}

impl TapConfig {
    pub const CABIN: Self = Self {
        target_width: FRAME_WIDTH,
        target_height: FRAME_HEIGHT,
        jpeg_quality: CABIN_JPEG_QUALITY,
        frame_interval: CABIN_FPS_INTERVAL,
        label: "cabin",
    };

    pub const CLUSTER: Self = Self {
        target_width: CLUSTER_WIDTH,
        target_height: CLUSTER_HEIGHT,
        jpeg_quality: CLUSTER_JPEG_QUALITY,
        frame_interval: FPS_INTERVAL,
        label: "cluster",
    };
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TripResetTarget {
    A,
    B,
    All,
}

impl TripResetTarget {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::A => "a",
            Self::B => "b",
            Self::All => "all",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClusterCommand {
    Next,
    Prev,
    Select(crate::settings::ClusterDesign),
    ResetTrip(TripResetTarget),
}

pub struct ClusterMeta {
    seq: AtomicU64,
    aspect_bits: AtomicU64,
    mobile_aspect_bits: AtomicU64,
    has_mobile_aspect: AtomicBool,
    mobile_viewport_changed: AtomicBool,
}

impl ClusterMeta {
    fn new(aspect: f64) -> Self {
        let normalized = normalize_aspect(aspect);
        Self {
            seq: AtomicU64::new(1),
            aspect_bits: AtomicU64::new(normalized.to_bits()),
            mobile_aspect_bits: AtomicU64::new(0),
            has_mobile_aspect: AtomicBool::new(false),
            mobile_viewport_changed: AtomicBool::new(false),
        }
    }

    pub fn set_aspect(&self, aspect: f64) {
        let next = normalize_aspect(aspect);
        let current = f64::from_bits(self.aspect_bits.load(Ordering::Acquire));
        if (current - next).abs() > 0.0005 {
            self.aspect_bits.store(next.to_bits(), Ordering::Release);
            self.seq.fetch_add(1, Ordering::AcqRel);
        }
    }

    pub fn set_mobile_aspect(&self, aspect: f64) {
        if !aspect.is_finite() || aspect < 1.0 {
            return;
        }
        let next = clamp_mobile_aspect(aspect);
        let had = self.has_mobile_aspect.load(Ordering::Acquire);
        let current = f64::from_bits(self.mobile_aspect_bits.load(Ordering::Acquire));
        if !had || (current - next).abs() > 0.002 {
            self.mobile_aspect_bits.store(next.to_bits(), Ordering::Release);
            self.has_mobile_aspect.store(true, Ordering::Release);
            self.mobile_viewport_changed.store(true, Ordering::Release);
        }
    }

    pub fn clear_mobile_aspect(&self) {
        if self.has_mobile_aspect.swap(false, Ordering::AcqRel) {
            self.mobile_viewport_changed.store(true, Ordering::Release);
        }
    }

    pub fn mobile_aspect(&self) -> Option<f64> {
        self.has_mobile_aspect
            .load(Ordering::Acquire)
            .then(|| f64::from_bits(self.mobile_aspect_bits.load(Ordering::Acquire)))
    }

    pub fn take_viewport_changed(&self) -> bool {
        self.mobile_viewport_changed.swap(false, Ordering::AcqRel)
    }

    pub fn snapshot(&self) -> (u64, f64) {
        (self.seq.load(Ordering::Acquire), f64::from_bits(self.aspect_bits.load(Ordering::Acquire)))
    }
}

fn normalize_aspect(aspect: f64) -> f64 {
    if aspect.is_finite() { aspect.clamp(1.25, 3.6) } else { f64::from(CLUSTER_WIDTH) / f64::from(CLUSTER_HEIGHT) }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Down,
    Move,
    Up,
    Cancel,
}

#[derive(Clone, Copy, Debug)]
pub struct Touch {
    pub session: u64,
    pub phase: Phase,
    /// Normalized within the original image (not within CSS black bars).
    pub x: f32,
    pub y: f32,
}

#[derive(Default)]
struct Picture {
    sequence: u64,
    jpeg: Option<Arc<Vec<u8>>>,
}

pub struct Shared {
    viewers: AtomicUsize,
    closed: AtomicBool,
    picture: Mutex<Picture>,
    picture_ready: Condvar,
}

impl Shared {
    fn close(&self) {
        // Change the condition under the same lock as the MJPEG wait.
        let _picture = self.picture.lock().unwrap_or_else(|e| e.into_inner());
        self.closed.store(true, Ordering::Release);
        self.picture_ready.notify_all();
    }

    fn publish(&self, jpeg: Vec<u8>) {
        let mut state = self.picture.lock().unwrap_or_else(|e| e.into_inner());
        state.sequence = state.sequence.wrapping_add(1);
        state.jpeg = Some(Arc::new(jpeg));
        self.picture_ready.notify_all();
    }

    fn has_viewers(&self) -> bool {
        self.viewers.load(Ordering::Acquire) != 0
    }
}

pub struct Lan {
    cabin: Arc<Shared>,
    cluster: Arc<Shared>,
    cluster_meta: Arc<ClusterMeta>,
    touches: Receiver<Touch>,
    cluster_commands: Receiver<ClusterCommand>,
    session: Arc<AtomicU64>,
    token: String,
    port: u16,
    listener_thread: Option<std::thread::JoinHandle<()>>,
}

#[derive(Clone)]
struct ServerContext {
    cabin: Arc<Shared>,
    cluster: Arc<Shared>,
    cluster_meta: Arc<ClusterMeta>,
    touches: SyncSender<Touch>,
    cluster_commands: SyncSender<ClusterCommand>,
    token: String,
    session: Arc<AtomicU64>,
    controller: Arc<AtomicBool>,
    width: u32,
    height: u32,
}

impl Lan {
    pub fn start(width: u32, height: u32) -> io::Result<Self> {
        Self::listen(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, PORT), width, height)
    }

    fn listen(addr: SocketAddrV4, width: u32, height: u32) -> io::Result<Self> {
        let listener = TcpListener::bind(addr)?;
        let port = listener.local_addr()?.port();

        let mut random = [0u8; 16];
        getrandom::fill(&mut random)
            .map_err(|e| io::Error::other(format!("LAN pairing token generation failed: {e}")))?;
        let token: String = random.iter().map(|b| format!("{b:02x}")).collect();
        let cabin = Arc::new(Shared {
            viewers: AtomicUsize::new(0),
            closed: AtomicBool::new(false),
            picture: Mutex::new(Picture::default()),
            picture_ready: Condvar::new(),
        });
        let cluster = Arc::new(Shared {
            viewers: AtomicUsize::new(0),
            closed: AtomicBool::new(false),
            picture: Mutex::new(Picture::default()),
            picture_ready: Condvar::new(),
        });
        let cluster_meta = Arc::new(ClusterMeta::new(f64::from(CLUSTER_WIDTH) / f64::from(CLUSTER_HEIGHT)));
        let (tx, touches) = mpsc::sync_channel(128);
        let (cluster_tx, cluster_commands) = mpsc::sync_channel(32);
        let session = Arc::new(AtomicU64::new(0));
        let controller = Arc::new(AtomicBool::new(false));
        let ctx = ServerContext {
            cabin: cabin.clone(),
            cluster: cluster.clone(),
            cluster_meta: cluster_meta.clone(),
            touches: tx,
            cluster_commands: cluster_tx,
            token: token.clone(),
            session: session.clone(),
            controller,
            width,
            height,
        };
        let listener_thread = std::thread::Builder::new().name("westplay-lan-http".into()).spawn(move || {
            let mut clients = Vec::<(TcpStream, std::thread::JoinHandle<()>)>::new();
            while !ctx.cabin.closed.load(Ordering::Acquire) && !ctx.cluster.closed.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((stream, addr)) => {
                        if ctx.cabin.closed.load(Ordering::Acquire) {
                            break;
                        }
                        clients.retain(|(_, worker)| !worker.is_finished());
                        if clients.len() >= MAX_CLIENTS || !allowed(addr.ip()) {
                            continue;
                        }
                        let Ok(socket) = stream.try_clone() else { continue };
                        let client_ctx = ctx.clone();
                        if let Ok(worker) =
                            std::thread::Builder::new().name("westplay-lan-client".into()).spawn(move || {
                                let _ = serve(stream, client_ctx);
                            })
                        {
                            clients.push((socket, worker));
                        }
                    }
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                    Err(e) => {
                        if !ctx.cabin.closed.load(Ordering::Acquire) {
                            crate::log!("Mobile WebUI listener stopped: {e}");
                        }
                        break;
                    }
                }
            }
            drop(listener);
            ctx.cabin.close();
            ctx.cluster.close();
            for (socket, _) in &clients {
                let _ = socket.shutdown(Shutdown::Both);
            }
            for (_, worker) in clients {
                let _ = worker.join();
            }
        })?;
        Ok(Self {
            cabin,
            cluster,
            cluster_meta,
            touches,
            cluster_commands,
            session,
            token,
            port,
            listener_thread: Some(listener_thread),
        })
    }

    pub fn running(&self) -> bool {
        !self.cabin.closed.load(Ordering::Acquire)
            && !self.cluster.closed.load(Ordering::Acquire)
            && self.listener_thread.as_ref().is_some_and(|worker| !worker.is_finished())
    }

    pub fn has_viewers(&self) -> bool {
        self.cabin.has_viewers() || self.cluster.has_viewers()
    }

    pub fn has_cabin_viewers(&self) -> bool {
        self.cabin.has_viewers()
    }

    pub fn has_cluster_viewers(&self) -> bool {
        self.cluster.has_viewers()
    }

    pub fn pairing_url(&self) -> Option<String> {
        lan_address().map(|ip| format!("http://{ip}:{}/?token={}", self.port, self.token))
    }

    pub fn cluster_pairing_url(&self) -> Option<String> {
        lan_address().map(|ip| format!("http://{ip}:{}/cluster?token={}", self.port, self.token))
    }

    pub fn cabin_shared(&self) -> Arc<Shared> {
        self.cabin.clone()
    }

    pub fn cluster_shared(&self) -> Arc<Shared> {
        self.cluster.clone()
    }

    pub fn set_cluster_aspect(&self, aspect: f64) {
        self.cluster_meta.set_aspect(aspect);
    }

    pub fn mobile_cluster_aspect(&self) -> Option<f64> {
        self.cluster_meta.mobile_aspect()
    }

    pub fn clear_mobile_cluster_aspect(&self) {
        self.cluster_meta.clear_mobile_aspect();
    }

    pub fn take_cluster_viewport_changed(&self) -> bool {
        self.cluster_meta.take_viewport_changed()
    }

    pub fn session(&self) -> u64 {
        self.session.load(Ordering::Acquire)
    }

    /// Called on the existing WebView2 STA, never on the network thread.
    pub fn next_touch(&self) -> Option<Touch> {
        self.touches.try_recv().ok()
    }

    pub fn next_cluster_command(&self) -> Option<ClusterCommand> {
        self.cluster_commands.try_recv().ok()
    }

    pub const fn max_touch_batch() -> usize {
        MAX_TOUCH_BATCH
    }

    pub const fn max_cluster_command_batch() -> usize {
        MAX_CLUSTER_COMMAND_BATCH
    }
}

impl Drop for Lan {
    fn drop(&mut self) {
        self.cabin.close();
        self.cluster.close();
        // Wake the blocking `accept()` immediately via a loopback connect so shutdown never waits.
        let wake = SocketAddrV4::new(Ipv4Addr::LOCALHOST, self.port);
        let _ = TcpStream::connect_timeout(&wake.into(), Duration::from_millis(200));
        if let Some(thread) = self.listener_thread.take() {
            let _ = thread.join();
        }
    }
}

/// Prefer physical LAN adapters (Ethernet / Wi-Fi) with an IPv4 gateway over virtual/tunnel
/// interfaces such as WSL, Hyper-V, VMware, or VPN TUN adapters (which often hijack the default
/// route or sort lower numerically than `192.168.x.x`). A directly connected LAN without a
/// gateway still works as a fallback.
fn lan_address() -> Option<Ipv4Addr> {
    use windows::Win32::Foundation::ERROR_BUFFER_OVERFLOW;
    use windows::Win32::NetworkManagement::IpHelper::{
        GAA_FLAG_INCLUDE_GATEWAYS, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER, GAA_FLAG_SKIP_MULTICAST,
        GetAdaptersAddresses, IF_TYPE_ETHERNET_CSMACD, IF_TYPE_GIGABITETHERNET, IF_TYPE_IEEE80211,
        IP_ADAPTER_ADDRESSES_LH,
    };
    use windows::Win32::NetworkManagement::Ndis::IfOperStatusUp;
    use windows::Win32::Networking::WinSock::{AF_INET, SOCKADDR_IN, SOCKET_ADDRESS};

    const { assert!(align_of::<IP_ADAPTER_ADDRESSES_LH>() <= align_of::<u64>()) };

    /// # Safety
    /// `address.lpSockaddr` must be null or point to at least `address.iSockaddrLength` valid bytes.
    unsafe fn sockaddr_ipv4(address: SOCKET_ADDRESS) -> Option<Ipv4Addr> {
        if address.lpSockaddr.is_null() || (address.iSockaddrLength as usize) < size_of::<SOCKADDR_IN>() {
            return None;
        }
        // SAFETY: Caller guarantees `lpSockaddr` points to at least `SOCKADDR_IN` valid bytes.
        let addr = unsafe { std::ptr::read_unaligned(address.lpSockaddr.cast::<SOCKADDR_IN>()) };
        if addr.sin_family != AF_INET {
            return None;
        }
        // SAFETY: All fields of `IN_ADDR_0_0` are plain `u8` bytes.
        let bytes = unsafe { addr.sin_addr.S_un.S_un_b };
        Some(Ipv4Addr::new(bytes.s_b1, bytes.s_b2, bytes.s_b3, bytes.s_b4))
    }

    /// # Safety
    /// `ptr` must be null or point to a valid NUL-terminated UTF-16 string.
    unsafe fn pwstr_lossy(ptr: windows::core::PWSTR) -> String {
        if ptr.is_null() {
            return String::new();
        }
        // SAFETY: Caller guarantees `ptr` is a valid NUL-terminated UTF-16 string.
        unsafe { ptr.to_string() }.unwrap_or_default()
    }

    let flags = GAA_FLAG_INCLUDE_GATEWAYS | GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER;
    let mut size = 16 * 1024u32;
    let mut words = Vec::<u64>::new();
    let mut status = ERROR_BUFFER_OVERFLOW.0;
    for _ in 0..4 {
        words.resize((size as usize).div_ceil(size_of::<u64>()), 0);
        let ptr = words.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        // SAFETY: `words` is 8-byte aligned and at least `size` bytes; Windows fills it or updates `size`.
        status = unsafe { GetAdaptersAddresses(u32::from(AF_INET.0), flags, None, Some(ptr), &mut size) };
        if status != ERROR_BUFFER_OVERFLOW.0 {
            break;
        }
    }
    if status != 0 || words.is_empty() {
        return None;
    }

    let mut candidates = Vec::new();
    let mut current = words.as_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
    while !current.is_null() {
        // SAFETY: `current` points to a valid `IP_ADAPTER_ADDRESSES_LH` node inside `words`.
        let adapter = unsafe { &*current };
        current = adapter.Next;
        if adapter.OperStatus != IfOperStatusUp {
            continue;
        }
        // SAFETY: Windows populates `FriendlyName` and `Description` as NUL-terminated wide strings.
        let (friendly, desc) = unsafe { (pwstr_lossy(adapter.FriendlyName), pwstr_lossy(adapter.Description)) };
        let is_virtual = is_virtual_adapter(&friendly, &desc, adapter.IfType);
        let is_lan_type =
            matches!(adapter.IfType, IF_TYPE_ETHERNET_CSMACD | IF_TYPE_IEEE80211 | IF_TYPE_GIGABITETHERNET);
        let mut has_gateway = false;
        let mut gw = adapter.FirstGatewayAddress;
        while !gw.is_null() {
            // SAFETY: `gw` points to a valid `IP_ADAPTER_GATEWAY_ADDRESS_LH` node inside `words`.
            let node = unsafe { &*gw };
            // SAFETY: `node.Address` comes from Windows' adapter list inside `words`.
            if unsafe { sockaddr_ipv4(node.Address) }.is_some() {
                has_gateway = true;
                break;
            }
            gw = node.Next;
        }
        let mut unicast = adapter.FirstUnicastAddress;
        while !unicast.is_null() {
            // SAFETY: `unicast` points to a valid `IP_ADAPTER_UNICAST_ADDRESS_LH` node inside `words`.
            let node = unsafe { &*unicast };
            // SAFETY: `node.Address` comes from Windows' adapter list inside `words`.
            if let Some(ip) = unsafe { sockaddr_ipv4(node.Address) }
                && ip.is_private()
            {
                candidates.push(LanCandidate { ip, is_virtual, has_gateway, is_lan_type, metric: adapter.Ipv4Metric });
            }
            unicast = node.Next;
        }
    }

    // Connecting a UDP socket selects a source address without sending a packet.
    let preferred = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok().and_then(|socket| {
        socket.connect((Ipv4Addr::new(192, 0, 2, 1), 9)).ok()?;
        socket.local_addr().ok().map(|addr| addr.ip())
    });
    pick_lan_address(&candidates, preferred)
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct LanCandidate {
    ip: Ipv4Addr,
    is_virtual: bool,
    has_gateway: bool,
    is_lan_type: bool,
    metric: u32,
}

fn is_virtual_adapter(friendly_name: &str, description: &str, if_type: u32) -> bool {
    const IF_TYPE_PROP_VIRTUAL: u32 = 53;
    const IF_TYPE_TUNNEL: u32 = 131;
    if matches!(if_type, IF_TYPE_PROP_VIRTUAL | IF_TYPE_TUNNEL) {
        return true;
    }
    let name = friendly_name.to_ascii_lowercase();
    let desc = description.to_ascii_lowercase();
    [
        "vethernet",
        "hyper-v",
        "wsl",
        "virtual",
        "vmware",
        "virtualbox",
        "vbox",
        "docker",
        "loopback",
        "tunnel",
        "wintun",
        "wireguard",
        "tailscale",
        "zerotier",
        "mihomo",
        "clash",
        "hamachi",
        "radmin",
        "tap-",
        "tap ",
        "vpn",
    ]
    .iter()
    .any(|needle| name.contains(needle) || desc.contains(needle))
}

fn pick_lan_address(candidates: &[LanCandidate], preferred: Option<IpAddr>) -> Option<Ipv4Addr> {
    candidates
        .iter()
        .min_by_key(|c| {
            (c.is_virtual, !c.has_gateway, !c.is_lan_type, Some(IpAddr::V4(c.ip)) != preferred, c.metric, c.ip)
        })
        .map(|c| c.ip)
}

fn allowed(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => ip.is_private() || ip.is_loopback(),
        IpAddr::V6(_) => false,
    }
}

struct Viewer(Arc<Shared>);
impl Viewer {
    fn enter(shared: Arc<Shared>) -> Option<Self> {
        let increment = shared
            .viewers
            .try_update(Ordering::AcqRel, Ordering::Acquire, |count| (count < MAX_VIEWERS).then_some(count + 1));
        increment.ok().map(|_| Self(shared))
    }
}
impl Drop for Viewer {
    fn drop(&mut self) {
        self.0.viewers.fetch_sub(1, Ordering::AcqRel);
    }
}

struct Controller(Arc<AtomicBool>, Arc<AtomicU64>);
impl Drop for Controller {
    fn drop(&mut self) {
        // Even if the event queue is full, the STA notices the new generation and releases the press.
        self.1.fetch_add(1, Ordering::AcqRel);
        self.0.store(false, Ordering::Release);
        crate::log!("LAN touch controller disconnected; releasing held buttons");
    }
}

fn serve(mut stream: TcpStream, ctx: ServerContext) -> io::Result<()> {
    if ctx.cabin.closed.load(Ordering::Acquire) {
        return Ok(());
    }
    // Winsock inherits the listener's nonblocking mode. Each client has its own thread
    // and uses timeouts so a request or frame split across TCP packets can be read in full.
    stream.set_nonblocking(false)?;
    let _ = stream.set_nodelay(true);
    stream.set_read_timeout(Some(Duration::from_secs(3)))?;
    stream.set_write_timeout(Some(Duration::from_millis(800)))?;
    let request = read_request(&mut stream)?;
    let (method, target, _version) = request
        .lines()
        .next()
        .and_then(|line| {
            let mut parts = line.split_ascii_whitespace();
            Some((parts.next()?, parts.next()?, parts.next()?))
        })
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "invalid HTTP request"))?;
    if method != "GET" {
        return respond(&mut stream, "405 Method Not Allowed", "text/plain", b"GET required");
    }
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let paired = query.split('&').any(|part| part.strip_prefix("token=") == Some(ctx.token.as_str()));
    if !paired {
        return respond(&mut stream, "403 Forbidden", "text/plain", b"Pairing token required");
    }
    match path {
        "/" | "/cluster" => {
            let initial_mode = if path == "/cluster" { "cluster" } else { "cabin" };
            let (_, aspect) = ctx.cluster_meta.snapshot();
            let html = include_str!("lan.html")
                .replace("__INITIAL_MODE__", initial_mode)
                .replace("__SOURCE_WIDTH__", &ctx.width.to_string())
                .replace("__SOURCE_HEIGHT__", &ctx.height.to_string())
                .replace("__CLUSTER_WIDTH__", &CLUSTER_WIDTH.to_string())
                .replace("__CLUSTER_HEIGHT__", &CLUSTER_HEIGHT.to_string())
                .replace("__CLUSTER_ASPECT__", &format!("{aspect:.6}"));
            respond(&mut stream, "200 OK", "text/html; charset=utf-8", html.as_bytes())
        }
        "/stream" => mjpeg(&mut stream, ctx.cabin),
        "/cluster/stream" => mjpeg(&mut stream, ctx.cluster),
        "/ws" => {
            if ctx.controller.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
                return respond(&mut stream, "409 Conflict", "text/plain", b"Another controller is connected");
            }
            let _guard = Controller(ctx.controller, ctx.session.clone());
            let id = ctx.session.fetch_add(1, Ordering::AcqRel) + 1;
            websocket_cabin(&mut stream, &request, ctx.touches, id, ctx.cabin)
        }
        "/cluster/ws" => websocket_cluster(&mut stream, &request, ctx.cluster_commands, ctx.cluster_meta, ctx.cluster),
        _ => respond(&mut stream, "404 Not Found", "text/plain", b"Not found"),
    }
}

fn read_request(stream: &mut TcpStream) -> io::Result<String> {
    let deadline = Instant::now() + Duration::from_secs(3);
    let mut bytes = Vec::with_capacity(1024);
    let mut buf = [0u8; 4096];
    while bytes.len() < 8192 {
        if Instant::now() >= deadline {
            return Err(io::ErrorKind::TimedOut.into());
        }
        let max_read = buf.len().min(8192 - bytes.len());
        let n = stream.read(&mut buf[..max_read])?;
        if n == 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "EOF before end of HTTP headers"));
        }
        let prev_len = bytes.len();
        bytes.extend_from_slice(&buf[..n]);
        let search_from = prev_len.saturating_sub(3);
        if let Some(rel) = bytes[search_from..].windows(4).position(|w| w == b"\r\n\r\n") {
            bytes.truncate(search_from + rel + 4);
            return String::from_utf8(bytes)
                .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "non-UTF8 headers"));
        }
    }
    Err(io::Error::new(io::ErrorKind::InvalidData, "oversize headers"))
}

fn respond(stream: &mut TcpStream, status: &str, mime: &str, body: &[u8]) -> io::Result<()> {
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\nConnection: close\r\n\r\n",
        body.len()
    )?;
    stream.write_all(body)
}

fn mjpeg(stream: &mut TcpStream, shared: Arc<Shared>) -> io::Result<()> {
    let _viewer = match Viewer::enter(shared.clone()) {
        Some(viewer) => viewer,
        None => return respond(stream, "503 Service Unavailable", "text/plain", b"Too many mirror viewers"),
    };
    stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=westplay\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\nConnection: close\r\n\r\n")?;
    let mut last = 0;
    let mut packet = Vec::with_capacity(128 * 1024);
    loop {
        if shared.closed.load(Ordering::Acquire) {
            return Ok(());
        }
        let mut guard = shared.picture.lock().unwrap_or_else(|e| e.into_inner());
        while guard.sequence == last && !shared.closed.load(Ordering::Acquire) {
            let (state, timeout) =
                shared.picture_ready.wait_timeout(guard, Duration::from_secs(4)).unwrap_or_else(|e| e.into_inner());
            guard = state;
            if timeout.timed_out() {
                break;
            }
        }
        if shared.closed.load(Ordering::Acquire) {
            return Ok(());
        }
        if guard.sequence == last {
            continue;
        }
        last = guard.sequence;
        let frame = guard.jpeg.clone();
        drop(guard);
        if let Some(jpeg) = frame {
            packet.clear();
            let _ = write!(packet, "--westplay\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\n\r\n", jpeg.len());
            packet.extend_from_slice(&jpeg);
            packet.extend_from_slice(b"\r\n");
            stream.write_all(&packet)?;
        }
    }
}

fn header<'a>(request: &'a str, key: &str) -> Option<&'a str> {
    request
        .lines()
        .skip(1)
        .filter_map(|line| line.split_once(':'))
        .find(|(name, _)| name.eq_ignore_ascii_case(key))
        .map(|(_, value)| value.trim())
}

fn accept_websocket(stream: &mut TcpStream, request: &str) -> io::Result<bool> {
    let host = header(request, "Host").unwrap_or_default();
    let origin = header(request, "Origin").unwrap_or_default();
    let key = header(request, "Sec-WebSocket-Key").unwrap_or_default();
    if host.is_empty()
        || !origin.eq_ignore_ascii_case(&format!("http://{host}"))
        || header(request, "Sec-WebSocket-Version") != Some("13")
        || !header(request, "Upgrade").is_some_and(|value| value.eq_ignore_ascii_case("websocket"))
        || !header(request, "Connection").is_some_and(|value| value.to_ascii_lowercase().contains("upgrade"))
        || base64::Engine::decode(&base64::engine::general_purpose::STANDARD, key)
            .ok()
            .is_none_or(|value| value.len() != 16)
    {
        respond(stream, "403 Forbidden", "text/plain", b"Invalid WebSocket handshake")?;
        return Ok(false);
    }
    let accept = websocket_accept(key);
    write!(
        stream,
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
    )?;
    Ok(true)
}

enum WsFrame {
    Text(Vec<u8>),
    Ping(Vec<u8>),
    Close,
    Timeout,
}

fn read_ws_frame(stream: &mut TcpStream) -> io::Result<Option<WsFrame>> {
    let mut head = [0u8; 2];
    match stream.read_exact(&mut head[..1]) {
        Ok(()) => {}
        Err(e) if matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) => {
            return Ok(Some(WsFrame::Timeout));
        }
        Err(e) => return Err(e),
    }
    stream.read_exact(&mut head[1..])?;
    // Browser-originated WS messages are FIN + masked. No fragmentation or large frames accepted.
    if head[0] & 0xf0 != 0x80 || head[1] & 0x80 == 0 {
        return Ok(None);
    }
    let opcode = head[0] & 0x0f;
    let len = (head[1] & 0x7f) as usize;
    if len > 125 {
        return Ok(None);
    }
    let mut mask = [0u8; 4];
    stream.read_exact(&mut mask)?;
    let mut message = vec![0u8; len];
    stream.read_exact(&mut message)?;
    for (i, b) in message.iter_mut().enumerate() {
        *b ^= mask[i % 4];
    }
    match opcode {
        8 => Ok(Some(WsFrame::Close)),
        9 => Ok(Some(WsFrame::Ping(message))),
        1 => Ok(Some(WsFrame::Text(message))),
        _ => Ok(None),
    }
}

fn write_ws_frame(stream: &mut TcpStream, opcode: u8, payload: &[u8]) -> io::Result<()> {
    debug_assert!(payload.len() <= 125);
    stream.write_all(&[0x80 | (opcode & 0x0f), payload.len() as u8])?;
    stream.write_all(payload)
}

fn websocket_cabin(
    stream: &mut TcpStream,
    request: &str,
    tx: SyncSender<Touch>,
    id: u64,
    shared: Arc<Shared>,
) -> io::Result<()> {
    if !accept_websocket(stream, request)? {
        return Ok(());
    }
    stream.set_read_timeout(Some(Duration::from_secs(1)))?;
    let mut last_seen = Instant::now();
    loop {
        if shared.closed.load(Ordering::Acquire) {
            return Ok(());
        }
        match read_ws_frame(stream)? {
            None | Some(WsFrame::Close) => return Ok(()),
            Some(WsFrame::Timeout) => {
                if last_seen.elapsed() > Duration::from_secs(3) {
                    return Ok(());
                }
            }
            Some(WsFrame::Ping(message)) => {
                last_seen = Instant::now();
                write_ws_frame(stream, 0x0a, &message)?;
            }
            Some(WsFrame::Text(message)) => {
                last_seen = Instant::now();
                if let Some(touch) = parse_touch(&message, id) {
                    // Move events are lossy under contention. The session epoch always cancels on disconnect.
                    if touch.phase == Phase::Move {
                        let _ = tx.try_send(touch);
                    } else if tx.try_send(touch).is_err() {
                        // A saturated queue must release the gesture, and never block service shutdown.
                        return Ok(());
                    }
                }
            }
        }
    }
}

fn send_cluster_meta(stream: &mut TcpStream, aspect: f64) -> io::Result<()> {
    let payload = format!(r#"{{"type":"clusterMeta","aspect":{aspect:.6}}}"#);
    write_ws_frame(stream, 0x01, payload.as_bytes())
}

fn websocket_cluster(
    stream: &mut TcpStream,
    request: &str,
    tx: SyncSender<ClusterCommand>,
    meta: Arc<ClusterMeta>,
    shared: Arc<Shared>,
) -> io::Result<()> {
    if !accept_websocket(stream, request)? {
        return Ok(());
    }
    let (mut last_seq, aspect) = meta.snapshot();
    send_cluster_meta(stream, aspect)?;
    stream.set_read_timeout(Some(Duration::from_millis(200)))?;
    let mut last_seen = Instant::now();
    loop {
        if shared.closed.load(Ordering::Acquire) {
            return Ok(());
        }
        let (seq, aspect) = meta.snapshot();
        if seq != last_seq {
            last_seq = seq;
            send_cluster_meta(stream, aspect)?;
        }
        match read_ws_frame(stream)? {
            None | Some(WsFrame::Close) => return Ok(()),
            Some(WsFrame::Timeout) => {
                if last_seen.elapsed() > Duration::from_secs(4) {
                    return Ok(());
                }
            }
            Some(WsFrame::Ping(message)) => {
                last_seen = Instant::now();
                write_ws_frame(stream, 0x0a, &message)?;
            }
            Some(WsFrame::Text(message)) => {
                last_seen = Instant::now();
                match parse_cluster_ws(&message) {
                    Some(ClusterWsMessage::Command(cmd)) => {
                        let _ = tx.try_send(cmd);
                    }
                    Some(ClusterWsMessage::ViewportAspect(aspect)) => {
                        meta.set_mobile_aspect(aspect);
                    }
                    None => {}
                }
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum ClusterWsMessage {
    Command(ClusterCommand),
    ViewportAspect(f64),
}

#[derive(serde::Deserialize)]
struct WireCommand {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    aspect: Option<f64>,
    #[serde(default)]
    design: Option<crate::settings::ClusterDesign>,
    #[serde(default)]
    target: Option<String>,
}

fn parse_cluster_ws(bytes: &[u8]) -> Option<ClusterWsMessage> {
    let msg: WireCommand = serde_json::from_slice(bytes).ok()?;
    match msg.kind.as_str() {
        "clusterCycle" => Some(ClusterWsMessage::Command(ClusterCommand::Next)),
        "clusterCyclePrev" => Some(ClusterWsMessage::Command(ClusterCommand::Prev)),
        "clusterSelect" => Some(ClusterWsMessage::Command(ClusterCommand::Select(msg.design?))),
        "clusterTripReset" => {
            let target = match msg.target.as_deref() {
                Some("b") => TripResetTarget::B,
                Some("all") => TripResetTarget::All,
                _ => TripResetTarget::A,
            };
            Some(ClusterWsMessage::Command(ClusterCommand::ResetTrip(target)))
        }
        "clusterViewport" => {
            let aspect = msg.aspect?;
            (aspect.is_finite() && aspect >= 1.0)
                .then(|| ClusterWsMessage::ViewportAspect(aspect.clamp(MIN_MOBILE_ASPECT, MAX_MOBILE_ASPECT)))
        }
        _ => None,
    }
}

#[derive(serde::Deserialize)]
struct WireTouch {
    #[serde(rename = "type")]
    kind: String,
    x: Option<f32>,
    y: Option<f32>,
}

fn parse_touch(bytes: &[u8], session: u64) -> Option<Touch> {
    let msg: WireTouch = serde_json::from_slice(bytes).ok()?;
    let phase = match msg.kind.as_str() {
        "down" => Phase::Down,
        "move" => Phase::Move,
        "up" => Phase::Up,
        "cancel" => Phase::Cancel,
        _ => return None,
    };
    let (x, y) = if phase == Phase::Cancel { (0.0, 0.0) } else { (msg.x?, msg.y?) };
    if !(x.is_finite() && y.is_finite() && (0.0..=1.0).contains(&x) && (0.0..=1.0).contains(&y)) {
        return None;
    }
    Some(Touch { session, phase, x, y })
}

/// SHA-1 is used ONLY by the RFC 6455 accept handshake, never for authentication.
fn websocket_accept(key: &str) -> String {
    let mut value = key.as_bytes().to_vec();
    value.extend_from_slice(b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
    base64::Engine::encode(&base64::engine::general_purpose::STANDARD, sha1(&value))
}

fn sha1(input: &[u8]) -> [u8; 20] {
    let mut message = input.to_vec();
    let bit_len = (message.len() as u64).wrapping_mul(8);
    message.push(0x80);
    while message.len() % 64 != 56 {
        message.push(0);
    }
    message.extend_from_slice(&bit_len.to_be_bytes());
    let mut h = [0x67452301u32, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
    for chunk in message.as_chunks::<64>().0 {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes(chunk[i * 4..i * 4 + 4].try_into().unwrap());
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let mut v = h;
        for (i, word) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((v[1] & v[2]) | ((!v[1]) & v[3]), 0x5a827999),
                20..=39 => (v[1] ^ v[2] ^ v[3], 0x6ed9eba1),
                40..=59 => ((v[1] & v[2]) | (v[1] & v[3]) | (v[2] & v[3]), 0x8f1bbcdc),
                _ => (v[1] ^ v[2] ^ v[3], 0xca62c1d6),
            };
            let next = v[0].rotate_left(5).wrapping_add(f).wrapping_add(v[4]).wrapping_add(k).wrapping_add(*word);
            v = [next, v[0], v[1].rotate_left(30), v[2], v[3]];
        }
        for i in 0..5 {
            h[i] = h[i].wrapping_add(v[i]);
        }
    }
    let mut out = [0u8; 20];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

#[derive(Clone, Copy)]
struct CaptureSchedule {
    due: Instant,
    interval: Duration,
    last_frame: u64,
    had_viewers: bool,
}

impl CaptureSchedule {
    #[cfg(test)]
    fn new(now: Instant) -> Self {
        Self::new_with_interval(now, FPS_INTERVAL)
    }

    fn new_with_interval(now: Instant, interval: Duration) -> Self {
        Self { due: now, interval, last_frame: 0, had_viewers: false }
    }

    fn set_interval(&mut self, interval: Duration) {
        self.interval = interval;
    }

    fn ready(&mut self, has_viewers: bool, closed: bool, frame_seq: u64, now: Instant) -> bool {
        if !has_viewers || closed {
            self.had_viewers = false;
            return false;
        }
        if frame_seq == 0 {
            return false;
        }
        if !self.had_viewers {
            return true;
        }
        frame_seq != self.last_frame && now + FPS_JITTER >= self.due
    }

    fn sent(&mut self, frame_seq: u64, now: Instant) {
        if !self.had_viewers || now >= self.due + self.interval {
            self.due = now + self.interval;
        } else {
            self.due += self.interval;
        }
        self.last_frame = frame_seq;
        self.had_viewers = true;
    }
}

/// Non-blocking GPU producer on the existing capture/STA thread. Double-buffered staging textures
/// overlap GPU readback (`westplay-lan-read`) with CPU RGB conversion + JPEG encoding (`westplay-lan-jpeg`).
pub struct Tap {
    shared: Arc<Shared>,
    dropped: Arc<AtomicBool>,
    free: Receiver<ID3D11Texture2D>,
    free_sender: SyncSender<ID3D11Texture2D>,
    frames: Option<SyncSender<ID3D11Texture2D>>,
    schedule: Cell<CaptureSchedule>,
    read_worker: Option<std::thread::JoinHandle<()>>,
    jpeg_worker: Option<std::thread::JoinHandle<()>>,
}

impl Tap {
    pub fn new(gpu: &Gpu, width: u32, height: u32, config: TapConfig, shared: Arc<Shared>) -> WinResult<Self> {
        let dropped = Arc::new(AtomicBool::new(false));
        let desc = D3D11_TEXTURE2D_DESC {
            Width: width,
            Height: height,
            MipLevels: 1,
            ArraySize: 1,
            Format: windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: windows::Win32::Graphics::Dxgi::Common::DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Usage: D3D11_USAGE_STAGING,
            BindFlags: 0,
            CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
            MiscFlags: 0,
        };
        let (free_tx, free) = mpsc::sync_channel(2);
        for _ in 0..2 {
            let mut texture = None;
            // SAFETY: This is our GPU and a local staging description.
            unsafe { gpu.device.CreateTexture2D(&desc, None, Some(&mut texture))? };
            let staging = texture.ok_or_else(windows::core::Error::empty)?;
            let _ = free_tx.send(staging);
        }
        let worker_free_tx = free_tx.clone();
        let (frames, frame_rx) = mpsc::sync_channel(1);
        let (raw_tx, raw_rx) = mpsc::sync_channel::<Vec<u8>>(1);
        // Double-buffered BGRA scratch pool shared between readback and JPEG encoder.
        let (bgra_free_tx, bgra_free_rx) = mpsc::sync_channel::<Vec<u8>>(2);
        let buf_len = width as usize * height as usize * 4;
        for _ in 0..2 {
            let _ = bgra_free_tx.try_send(Vec::new());
        }
        let context = gpu.context.clone();
        let read_hub = shared.clone();
        let read_dropped = dropped.clone();
        let read_recycle_tx = bgra_free_tx.clone();
        let read_label = config.label;
        let read_worker = std::thread::Builder::new()
            .name(format!("westplay-lan-read-{read_label}"))
            .spawn(move || {
                while let Ok(texture) = frame_rx.recv() {
                    if read_dropped.load(Ordering::Acquire) {
                        break;
                    }
                    let mut bgra = bgra_free_rx.try_recv().unwrap_or_default();
                    let pixels =
                        readback(&context, &texture, (width, height), &read_hub, &read_dropped, &mut bgra, buf_len);
                    if worker_free_tx.send(texture).is_err() || read_dropped.load(Ordering::Acquire) {
                        break;
                    }
                    match pixels {
                        Ok(true) if read_hub.has_viewers() && !read_hub.closed.load(Ordering::Acquire) => {
                            if raw_tx.send(bgra).is_err() {
                                break;
                            }
                        }
                        Err(e) if e.code() != DXGI_ERROR_WAS_STILL_DRAWING => {
                            let _ = read_recycle_tx.try_send(bgra);
                            crate::log!("LAN mirror ({read_label}) staging readback failed: {e}");
                            break;
                        }
                        _ => {
                            let _ = read_recycle_tx.try_send(bgra);
                        }
                    }
                }
            })
            .map_err(|_| windows::core::Error::empty())?;
        let encode_hub = shared.clone();
        let encode_dropped = dropped.clone();
        let jpeg_label = config.label;
        let target_width = config.target_width;
        let target_height = config.target_height;
        let jpeg_quality = config.jpeg_quality;
        let jpeg_worker = std::thread::Builder::new()
            .name(format!("westplay-lan-jpeg-{jpeg_label}"))
            .spawn(move || {
                let _com = ComApartment::init();
                let mut wic = match WicJpegEncoder::new() {
                    Ok(encoder) => Some(encoder),
                    Err(e) => {
                        crate::log!("LAN mirror ({jpeg_label}) WIC JPEG init failed, falling back to CPU encoder: {e}");
                        None
                    }
                };
                let mut rgb = Vec::new();
                let mut wic_logged_fallback = false;
                let mut last_jpeg_cap: usize = 128 * 1024;
                let mut stat_start = Instant::now();
                let mut stat_frames = 0u64;
                let mut stat_encode = Duration::ZERO;
                while let Ok(bgra) = raw_rx.recv() {
                    if encode_dropped.load(Ordering::Acquire) {
                        break;
                    }
                    if !encode_hub.has_viewers() || encode_hub.closed.load(Ordering::Acquire) {
                        let _ = bgra_free_tx.try_send(bgra);
                        stat_start = Instant::now();
                        stat_frames = 0;
                        stat_encode = Duration::ZERO;
                        continue;
                    }
                    let t0 = Instant::now();
                    let mut jpeg = Vec::with_capacity(last_jpeg_cap);
                    let wic_ok = match wic.as_mut() {
                        Some(encoder) => match encoder.encode(
                            &bgra,
                            width,
                            height,
                            target_width,
                            target_height,
                            jpeg_quality,
                            &mut jpeg,
                        ) {
                            Ok(()) => true,
                            Err(e) => {
                                if !wic_logged_fallback {
                                    wic_logged_fallback = true;
                                    crate::log!(
                                        "LAN mirror ({jpeg_label}) WIC JPEG encode failed, using CPU fallback: {e}"
                                    );
                                }
                                jpeg.clear();
                                false
                            }
                        },
                        None => false,
                    };
                    let encoded = if wic_ok {
                        let _ = bgra_free_tx.try_send(bgra);
                        true
                    } else {
                        scale_bgra_into(&bgra, width, height, target_width, target_height, &mut rgb);
                        let _ = bgra_free_tx.try_send(bgra);
                        JpegEncoder::new_with_quality(&mut jpeg, jpeg_quality)
                            .encode(&rgb, target_width, target_height, image::ExtendedColorType::Rgb8)
                            .is_ok()
                    };
                    if encoded {
                        last_jpeg_cap = last_jpeg_cap.max(jpeg.len()).min(1024 * 1024);
                        stat_encode += t0.elapsed();
                        stat_frames += 1;
                        encode_hub.publish(jpeg);
                        let elapsed = stat_start.elapsed();
                        if elapsed >= Duration::from_secs(10) && stat_frames > 0 {
                            let secs = elapsed.as_secs_f64();
                            let fps = stat_frames as f64 / secs;
                            let avg_ms = stat_encode.as_secs_f64() * 1000.0 / stat_frames as f64;
                            crate::log!(
                                "LAN mirror ({jpeg_label}): {fps:.1} fps encoded ({stat_frames} frames in {secs:.1}s, avg {avg_ms:.1}ms/frame)"
                            );
                            stat_start = Instant::now();
                            stat_frames = 0;
                            stat_encode = Duration::ZERO;
                        }
                    }
                }
            })
            .map_err(|_| windows::core::Error::empty())?;
        Ok(Self {
            shared,
            dropped,
            free,
            free_sender: free_tx,
            frames: Some(frames),
            schedule: Cell::new(CaptureSchedule::new_with_interval(Instant::now(), config.frame_interval)),
            read_worker: Some(read_worker),
            jpeg_worker: Some(jpeg_worker),
        })
    }

    pub fn set_max_fps(&self, fps: u32) {
        let clamped = fps.clamp(15, 60);
        let mut schedule = self.schedule.get();
        schedule.set_interval(Duration::from_micros(1_000_000 / u64::from(clamped)));
        self.schedule.set(schedule);
    }

    pub fn failed(&self) -> bool {
        self.read_worker.as_ref().is_none_or(std::thread::JoinHandle::is_finished)
            || self.jpeg_worker.as_ref().is_none_or(std::thread::JoinHandle::is_finished)
    }

    /// Copies directly from `Capture::clean` into a staging texture (no DXGI KeyedMutex contention with the game).
    pub fn try_capture(&self, context: &ID3D11DeviceContext, source: &ID3D11Texture2D, frame_seq: u64, now: Instant) {
        let mut schedule = self.schedule.get();
        let ready =
            schedule.ready(self.shared.has_viewers(), self.shared.closed.load(Ordering::Acquire), frame_seq, now);
        self.schedule.set(schedule);
        if !ready {
            return;
        }
        let Some(frames) = self.frames.as_ref() else { return };
        let Ok(staging) = self.free.try_recv() else { return };
        // SAFETY: `source` (`Capture::clean`) and `staging` are live same-size textures on this device; `staging` is not
        // mapped until returned by the readback worker.
        unsafe {
            context.CopyResource(&staging, source);
            context.Flush(); // enqueue work only; never wait for GPU completion on the STA
        }
        match frames.try_send(staging) {
            Ok(()) => {
                schedule.sent(frame_seq, now);
                self.schedule.set(schedule);
            }
            Err(mpsc::TrySendError::Full(returned) | mpsc::TrySendError::Disconnected(returned)) => {
                let _ = self.free_sender.try_send(returned);
            }
        }
    }
}

impl Drop for Tap {
    fn drop(&mut self) {
        // Signal workers to stop polling, close the input channel so `read_worker` exits (which drops `raw_tx`
        // so `jpeg_worker` exits), and join both threads before releasing GPU/staging references.
        self.dropped.store(true, Ordering::Release);
        self.frames.take();
        if let Some(handle) = self.read_worker.take() {
            let _ = handle.join();
        }
        if let Some(handle) = self.jpeg_worker.take() {
            let _ = handle.join();
        }
    }
}

fn readback(
    context: &ID3D11DeviceContext,
    staging: &ID3D11Texture2D,
    (width, height): (u32, u32),
    shared: &Shared,
    dropped: &AtomicBool,
    bgra: &mut Vec<u8>,
    buf_len: usize,
) -> WinResult<bool> {
    let start = Instant::now();
    let mut retries = 0;
    // Keep this staging copy while the GPU completes it. Replacing it after only a few polls can
    // discard every frame on a busy GPU. Only the worker sleeps between nonblocking Map calls.
    while shared.has_viewers() && !shared.closed.load(Ordering::Acquire) && !dropped.load(Ordering::Acquire) {
        // SAFETY: The GPU context is multithread protected by `Gpu::new`; DO_NOT_WAIT prevents a GPU wait.
        unsafe {
            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            let result =
                context.Map(staging, 0, D3D11_MAP_READ, D3D11_MAP_FLAG_DO_NOT_WAIT.0 as u32, Some(&mut mapped));
            if let Err(e) = result {
                if e.code() != DXGI_ERROR_WAS_STILL_DRAWING || start.elapsed() >= READBACK_TIMEOUT {
                    return Err(e);
                }
            } else {
                if bgra.len() != buf_len {
                    bgra.resize(buf_len, 0);
                }
                for y in 0..height as usize {
                    std::ptr::copy_nonoverlapping(
                        (mapped.pData as *const u8).add(y * mapped.RowPitch as usize),
                        bgra.as_mut_ptr().add(y * width as usize * 4),
                        width as usize * 4,
                    );
                }
                context.Unmap(staging, 0);
                if retries >= 4 {
                    static SAID: std::sync::Once = std::sync::Once::new();
                    SAID.call_once(|| {
                        crate::log!("LAN mirror staging ready after {:?} and {retries} busy polls", start.elapsed());
                    });
                }
                return Ok(true);
            }
        }
        retries += 1;
        std::thread::sleep(READBACK_RETRY);
    }
    Ok(false)
}

struct ComApartment(bool);

impl ComApartment {
    fn init() -> Self {
        // SAFETY: Initializes COM MTA on the dedicated JPEG worker thread; balanced in `Drop`.
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        Self(hr.is_ok())
    }
}

impl Drop for ComApartment {
    fn drop(&mut self) {
        if self.0 {
            // SAFETY: Matches the successful `CoInitializeEx` call on this thread.
            unsafe { CoUninitialize() };
        }
    }
}

/// Native Windows WIC JPEG encoder consuming BGRA staging frames directly with zero pixel-swizzle loop.
struct WicJpegEncoder {
    factory: IWICImagingFactory,
    stream: IStream,
    letterbox: Vec<u8>,
}

impl WicJpegEncoder {
    fn new() -> WinResult<Self> {
        // SAFETY: COM is initialized on the worker thread; `CLSID_WICImagingFactory` is an in-proc WIC factory.
        let factory: IWICImagingFactory =
            unsafe { CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)? };
        // SAFETY: Allocates an auto-growing HGLOBAL-backed `IStream` owned by the stream object.
        let stream = unsafe { CreateStreamOnHGlobal(Default::default(), true)? };
        Ok(Self { factory, stream, letterbox: Vec::new() })
    }

    #[allow(clippy::too_many_arguments)]
    fn encode(
        &mut self,
        bgra: &[u8],
        sw: u32,
        sh: u32,
        tw: u32,
        th: u32,
        quality: u8,
        out: &mut Vec<u8>,
    ) -> WinResult<()> {
        if sw == 0 || sh == 0 || tw == 0 || th == 0 {
            return Err(windows::core::Error::empty());
        }
        let needed_src = sw as usize * sh as usize * 4;
        if bgra.len() < needed_src {
            return Err(windows::core::Error::empty());
        }

        // SAFETY: All WIC COM calls operate on this worker thread's objects and valid bounded slices.
        unsafe {
            self.stream.SetSize(0)?;
            self.stream.Seek(0, STREAM_SEEK_SET, None)?;

            let src_bitmap = self.factory.CreateBitmapFromMemory(
                sw,
                sh,
                &GUID_WICPixelFormat32bppBGR,
                sw * 4,
                &bgra[..needed_src],
            )?;
            let source: IWICBitmapSource = if sw == tw && sh == th {
                src_bitmap.cast()?
            } else {
                let (dw, dh, ox, oy) = letterbox_rect(sw, sh, tw, th);
                let scaler = self.factory.CreateBitmapScaler()?;
                scaler.Initialize(&src_bitmap, dw, dh, WICBitmapInterpolationModeLinear)?;
                if dw == tw && dh == th {
                    scaler.cast()?
                } else {
                    let needed_dst = tw as usize * th as usize * 4;
                    if self.letterbox.len() != needed_dst {
                        self.letterbox.resize(needed_dst, 0);
                    } else {
                        self.letterbox.fill(0);
                    }
                    let offset = (oy as usize * tw as usize + ox as usize) * 4;
                    scaler.CopyPixels(std::ptr::null(), tw * 4, &mut self.letterbox[offset..])?;
                    self.factory
                        .CreateBitmapFromMemory(tw, th, &GUID_WICPixelFormat32bppBGR, tw * 4, &self.letterbox)?
                        .cast()?
                }
            };

            let encoder = self.factory.CreateEncoder(&GUID_ContainerFormatJpeg, std::ptr::null())?;
            encoder.Initialize(&self.stream, WICBitmapEncoderNoCache)?;

            let mut frame = None;
            let mut props = None;
            encoder.CreateNewFrame(&mut frame, &mut props)?;
            let frame = frame.ok_or_else(windows::core::Error::empty)?;
            if let Some(bag) = &props {
                let prop = PROPBAG2 { pstrName: PWSTR(w!("ImageQuality").as_ptr() as *mut u16), ..Default::default() };
                let value = VARIANT {
                    Anonymous: VARIANT_0 {
                        Anonymous: ManuallyDrop::new(VARIANT_0_0 {
                            vt: VT_R4,
                            wReserved1: 0,
                            wReserved2: 0,
                            wReserved3: 0,
                            Anonymous: VARIANT_0_0_0 { fltVal: (f32::from(quality) / 100.0).clamp(0.05, 1.0) },
                        }),
                    },
                };
                bag.Write(1, &prop, &value)?;
            }
            frame.Initialize(props.as_ref())?;
            frame.SetSize(tw, th)?;
            let mut pixel_format = GUID_WICPixelFormat24bppBGR;
            frame.SetPixelFormat(&mut pixel_format)?;
            frame.WriteSource(&source, std::ptr::null())?;
            frame.Commit()?;
            encoder.Commit()?;

            let mut stat = STATSTG::default();
            self.stream.Stat(&mut stat, STATFLAG_NONAME)?;
            let len = usize::try_from(stat.cbSize).map_err(|_| windows::core::Error::empty())?;
            let hglobal = GetHGlobalFromStream(&self.stream)?;
            let ptr = GlobalLock(hglobal) as *const u8;
            if ptr.is_null() {
                return Err(windows::core::Error::empty());
            }
            out.clear();
            out.extend_from_slice(std::slice::from_raw_parts(ptr, len));
            let _ = GlobalUnlock(hglobal);
            Ok(())
        }
    }
}

fn letterbox_rect(sw: u32, sh: u32, tw: u32, th: u32) -> (u32, u32, u32, u32) {
    let scale = (tw as f64 / sw as f64).min(th as f64 / sh as f64);
    let dw = (sw as f64 * scale).round().clamp(1.0, tw as f64) as u32;
    let dh = (sh as f64 * scale).round().clamp(1.0, th as f64) as u32;
    (dw, dh, (tw - dw) / 2, (th - dh) / 2)
}

/// Letterbox if the producer is not 16:9. Alpha is composited onto black for JPEG.
fn scale_bgra_into(source: &[u8], sw: u32, sh: u32, tw: u32, th: u32, out: &mut Vec<u8>) {
    let needed = tw as usize * th as usize * 3;
    out.resize(needed, 0);
    if sw == 0 || sh == 0 {
        out.fill(0);
        return;
    }
    if sw == tw && sh == th && source.len() >= sw as usize * sh as usize * 4 {
        for (src, dst) in source.as_chunks::<4>().0.iter().zip(out.as_chunks_mut::<3>().0.iter_mut()) {
            dst[0] = src[2];
            dst[1] = src[1];
            dst[2] = src[0];
        }
        return;
    }
    out.fill(0);
    let (dw, dh, ox, oy) = letterbox_rect(sw, sh, tw, th);
    for y in 0..dh {
        for x in 0..dw {
            let sx = (x as u64 * sw as u64 / dw as u64) as usize;
            let sy = (y as u64 * sh as u64 / dh as u64) as usize;
            let si = (sy * sw as usize + sx) * 4;
            let di = (((oy + y) * tw + ox + x) * 3) as usize;
            if si + 3 < source.len() {
                out[di] = source[si + 2];
                out[di + 1] = source[si + 1];
                out[di + 2] = source[si];
            }
        }
    }
}

#[cfg(test)]
fn scale_bgra(source: &[u8], sw: u32, sh: u32, tw: u32, th: u32) -> Vec<u8> {
    let mut out = Vec::new();
    scale_bgra_into(source, sw, sh, tw, th, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routes_require_pairing_and_shutdown_releases_the_port() {
        use std::io::{BufRead, BufReader};

        fn request(server: &Lan, target: &str, websocket: bool) -> (BufReader<TcpStream>, String) {
            let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, server.port);
            let mut stream = TcpStream::connect_timeout(&address.into(), Duration::from_secs(2)).unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            write!(stream, "GET {target} HTTP/1.1\r\nHost: {address}\r\n").unwrap();
            if websocket {
                write!(stream, "Origin: http://{address}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n").unwrap();
            }
            stream.write_all(b"\r\n").unwrap();
            let mut reader = BufReader::new(stream);
            let mut status = String::new();
            reader.read_line(&mut status).unwrap();
            (reader, status)
        }

        let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, 0);
        let server = Lan::listen(address, 1280, 720).unwrap();
        let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, server.port);
        assert!(Lan::listen(address, 1280, 720).is_err(), "an occupied port must fail");
        for (path, ws) in [
            ("/", false),
            ("/cluster", false),
            ("/stream?token=wrong", false),
            ("/cluster/stream?token=wrong", false),
            ("/ws", true),
            ("/cluster/ws", true),
        ] {
            assert_eq!(request(&server, path, ws).1, "HTTP/1.1 403 Forbidden\r\n");
        }
        assert_eq!(request(&server, &format!("/?token={}", server.token), false).1, "HTTP/1.1 200 OK\r\n");
        assert_eq!(request(&server, &format!("/cluster?token={}", server.token), false).1, "HTTP/1.1 200 OK\r\n");
        assert_eq!(request(&server, &format!("/stream?token={}", server.token), false).1, "HTTP/1.1 200 OK\r\n");
        assert_eq!(
            request(&server, &format!("/cluster/stream?token={}", server.token), false).1,
            "HTTP/1.1 200 OK\r\n"
        );
        let (mut socket, status) = request(&server, &format!("/ws?token={}", server.token), true);
        assert_eq!(status, "HTTP/1.1 101 Switching Protocols\r\n");
        while {
            let mut header = String::new();
            socket.read_line(&mut header).unwrap() != 0 && header != "\r\n"
        } {}
        let payload = br#"{"type":"down","x":0.25,"y":0.5}"#;
        let mask = [1, 2, 3, 4];
        let mut frame = vec![0x81, 0x80 | payload.len() as u8];
        frame.extend(mask);
        frame.extend(payload.iter().enumerate().map(|(i, byte)| byte ^ mask[i % 4]));
        socket.get_mut().write_all(&frame).unwrap();
        let touch = server.touches.recv_timeout(Duration::from_secs(2)).unwrap();
        assert_eq!((touch.phase, touch.x, touch.y), (Phase::Down, 0.25, 0.5));

        let (mut cluster_socket, cluster_status) =
            request(&server, &format!("/cluster/ws?token={}", server.token), true);
        assert_eq!(cluster_status, "HTTP/1.1 101 Switching Protocols\r\n");
        while {
            let mut header = String::new();
            cluster_socket.read_line(&mut header).unwrap() != 0 && header != "\r\n"
        } {}
        // Initial server->client clusterMeta frame arrives immediately on connect.
        let mut meta_head = [0u8; 2];
        cluster_socket.read_exact(&mut meta_head).unwrap();
        assert_eq!(meta_head[0], 0x81);
        let meta_len = (meta_head[1] & 0x7f) as usize;
        let mut meta_body = vec![0u8; meta_len];
        cluster_socket.read_exact(&mut meta_body).unwrap();
        let meta_str = std::str::from_utf8(&meta_body).unwrap();
        assert!(meta_str.contains(r#""type":"clusterMeta""#), "unexpected meta frame: {meta_str}");

        let cycle_payload = br#"{"type":"clusterCycle"}"#;
        let mut cycle_frame = vec![0x81, 0x80 | cycle_payload.len() as u8];
        cycle_frame.extend(mask);
        cycle_frame.extend(cycle_payload.iter().enumerate().map(|(i, byte)| byte ^ mask[i % 4]));
        cluster_socket.get_mut().write_all(&cycle_frame).unwrap();
        let cmd = server.cluster_commands.recv_timeout(Duration::from_secs(2)).unwrap();
        assert_eq!(cmd, ClusterCommand::Next);

        let old_token = server.token.clone();
        drop(server);
        match socket.read(&mut [0; 1]) {
            Ok(0) => {}
            Err(e) if matches!(e.kind(), io::ErrorKind::ConnectionReset | io::ErrorKind::ConnectionAborted) => {}
            result => panic!("the WebSocket should be closed: {result:?}"),
        }
        let restarted = Lan::listen(address, 1280, 720).unwrap();
        assert_ne!(restarted.token, old_token);
        assert_eq!(request(&restarted, &format!("/ws?token={old_token}"), true).1, "HTTP/1.1 403 Forbidden\r\n");
        assert_eq!(
            request(&restarted, &format!("/cluster/ws?token={old_token}"), true).1,
            "HTTP/1.1 403 Forbidden\r\n"
        );
    }

    #[test]
    fn rfc6455_handshake() {
        assert_eq!(websocket_accept("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
    }

    #[test]
    fn private_addresses_and_touch_coordinates_are_validated() {
        assert!(parse_touch(br#"{"type":"down","x":0.5,"y":0.25}"#, 9).is_some());
        assert!(parse_touch(br#"{"type":"down","x":-0.1,"y":0.5}"#, 9).is_none());
        assert!(parse_touch(br#"{"type":"move","x":2,"y":0.5}"#, 9).is_none());
        assert!(allowed("192.168.1.9".parse().unwrap()));
        assert!(!allowed("8.8.8.8".parse().unwrap()));
    }

    #[test]
    fn letterbox_preserves_aspect_ratio() {
        let rgb = scale_bgra(&[255u8; 4 * 4 * 4], 4, 4, 8, 4);
        assert_eq!(&rgb[0..3], &[0, 0, 0]);
        assert_eq!(&rgb[3 * 2..3 * 3], &[255, 255, 255]);
    }

    #[test]
    fn prefers_physical_lan_over_wsl_or_vpn_virtual_adapters() {
        let wsl = LanCandidate {
            ip: Ipv4Addr::new(172, 24, 192, 1),
            is_virtual: is_virtual_adapter("vEthernet (WSL (Hyper-V firewall))", "Hyper-V Virtual Ethernet Adapter", 6),
            has_gateway: false,
            is_lan_type: true,
            metric: 15,
        };
        let wifi = LanCandidate {
            ip: Ipv4Addr::new(192, 168, 112, 162),
            is_virtual: is_virtual_adapter("WLAN", "Intel(R) Wi-Fi 7 BE200 320MHz", 71),
            has_gateway: true,
            is_lan_type: true,
            metric: 35,
        };
        assert!(wsl.is_virtual);
        assert!(!wifi.is_virtual);
        // Even when a TUN proxy (e.g. 198.18.0.1) hijacks the default route, WLAN beats WSL.
        assert_eq!(
            pick_lan_address(&[wsl.clone(), wifi.clone()], Some(IpAddr::V4(Ipv4Addr::new(198, 18, 0, 1)))),
            Some(wifi.ip)
        );
        // When both Ethernet and Wi-Fi are connected, prefer whichever the default route uses.
        let ethernet = LanCandidate {
            ip: Ipv4Addr::new(192, 168, 112, 50),
            is_virtual: false,
            has_gateway: true,
            is_lan_type: true,
            metric: 25,
        };
        let (wsl_ip, eth_ip, wifi_ip) = (wsl.ip, ethernet.ip, wifi.ip);
        assert_eq!(pick_lan_address(&[ethernet.clone(), wifi.clone()], Some(IpAddr::V4(wifi_ip))), Some(wifi_ip));
        assert_eq!(pick_lan_address(&[ethernet, wifi], None), Some(eth_ip));
        // Fall back to a virtual adapter only when no physical adapter exists.
        assert_eq!(pick_lan_address(&[wsl], None), Some(wsl_ip));
        // Detect real live LAN selection on this host (sanity: if present, returns a private IPv4).
        if let Some(ip) = lan_address() {
            println!("detected lan_address = {ip}");
            assert!(ip.is_private(), "{ip}");
        }
    }

    #[test]
    fn capture_schedule_skips_idle_frames_and_wakes_on_viewer_or_change() {
        let t0 = Instant::now();
        let mut schedule = CaptureSchedule::new(t0);
        // No viewers -> never capture.
        assert!(!schedule.ready(false, false, 1, t0));
        // First viewer arrives -> captures current frame even once.
        assert!(schedule.ready(true, false, 1, t0));
        schedule.sent(1, t0);
        // Same frame while viewer stays -> skipped (idle screen saves GPU/JPEG work).
        assert!(!schedule.ready(true, false, 1, t0 + Duration::from_millis(50)));
        // New frame too soon (< FPS_INTERVAL) -> throttled.
        assert!(!schedule.ready(true, false, 2, t0 + Duration::from_millis(10)));
        // New frame past FPS_INTERVAL -> captured.
        let t1 = t0 + FPS_INTERVAL;
        assert!(schedule.ready(true, false, 2, t1));
        schedule.sent(2, t1);
        // Viewers leave, then another joins later on the same frame -> captures fresh frame.
        assert!(!schedule.ready(false, false, 2, t1 + Duration::from_millis(50)));
        assert!(schedule.ready(true, false, 2, t1 + FPS_INTERVAL));
    }

    #[test]
    fn capture_schedule_holds_60fps_on_jittery_60hz_stream() {
        let start = Instant::now();
        let mut schedule = CaptureSchedule::new(start);
        let mut captured = 0u32;
        for i in 0..60u32 {
            // Simulate 60 Hz capture arriving up to 1.5 ms early (matching FRAME_JITTER).
            let jitter = if i % 2 == 0 { Duration::ZERO } else { Duration::from_micros(1_500) };
            let now = start + Duration::from_micros(16_667 * u64::from(i)).saturating_sub(jitter);
            let seq = u64::from(i) + 1;
            if schedule.ready(true, false, seq, now) {
                schedule.sent(seq, now);
                captured += 1;
            }
        }
        assert!((59..=60).contains(&captured), "expected ~60 fps on 60Hz jittery stream, got {captured}");

        // A ~120 Hz stream (8.333 ms interval) must cap cleanly at ~60 fps instead of bursting above limit.
        let mut s120 = CaptureSchedule::new(start);
        let mut c120 = 0u32;
        for i in 0..120u32 {
            let now = start + Duration::from_micros(8_333 * u64::from(i));
            let seq = u64::from(i) + 1;
            if s120.ready(true, false, seq, now) {
                s120.sent(seq, now);
                c120 += 1;
            }
        }
        assert!((59..=61).contains(&c120), "expected ~60 fps cap on 120Hz stream, got {c120}");
    }

    #[test]
    fn cluster_meta_and_commands_work_cleanly() {
        let meta = ClusterMeta::new(2.40);
        let (seq1, a1) = meta.snapshot();
        assert_eq!(seq1, 1);
        assert!((a1 - 2.40).abs() < 1e-6);

        // No-op update does not bump sequence.
        meta.set_aspect(2.4001);
        assert_eq!(meta.snapshot().0, seq1);

        // Meaningful aspect change bumps sequence and clamps out-of-range values.
        meta.set_aspect(2.50);
        let (seq2, a2) = meta.snapshot();
        assert_eq!(seq2, 2);
        assert!((a2 - 2.50).abs() < 1e-6);

        meta.set_aspect(f64::NAN);
        let (seq3, a3) = meta.snapshot();
        assert_eq!(seq3, 3);
        assert!((a3 - (f64::from(CLUSTER_WIDTH) / f64::from(CLUSTER_HEIGHT))).abs() < 1e-6);

        assert_eq!(
            parse_cluster_ws(br#"{"type":"clusterCycle"}"#),
            Some(ClusterWsMessage::Command(ClusterCommand::Next))
        );
        assert_eq!(
            parse_cluster_ws(br#"{"type":"clusterCyclePrev"}"#),
            Some(ClusterWsMessage::Command(ClusterCommand::Prev))
        );
        assert_eq!(
            parse_cluster_ws(br#"{"type":"clusterSelect","design":"info"}"#),
            Some(ClusterWsMessage::Command(ClusterCommand::Select(crate::settings::ClusterDesign::Info)))
        );
        assert_eq!(
            parse_cluster_ws(br#"{"type":"clusterSelect","design":"service"}"#),
            Some(ClusterWsMessage::Command(ClusterCommand::Select(crate::settings::ClusterDesign::Info)))
        );
        assert_eq!(
            parse_cluster_ws(br#"{"type":"clusterTripReset","target":"b"}"#),
            Some(ClusterWsMessage::Command(ClusterCommand::ResetTrip(TripResetTarget::B)))
        );
        assert_eq!(
            parse_cluster_ws(br#"{"type":"clusterTripReset"}"#),
            Some(ClusterWsMessage::Command(ClusterCommand::ResetTrip(TripResetTarget::A)))
        );
        assert_eq!(
            parse_cluster_ws(br#"{"type":"clusterViewport","aspect":2.17}"#),
            Some(ClusterWsMessage::ViewportAspect(2.17))
        );
        assert_eq!(parse_cluster_ws(br#"{"type":"clusterViewport","aspect":0.5}"#), None);
        assert_eq!(parse_cluster_ws(br#"{"type":"ping"}"#), None);
        assert_eq!(parse_cluster_ws(br#"invalid"#), None);

        // Mobile viewport tracking & reset
        meta.set_mobile_aspect(0.5);
        assert_eq!(meta.mobile_aspect(), None);
        meta.set_mobile_aspect(19.5 / 9.0);
        assert!(meta.take_viewport_changed());
        assert!((meta.mobile_aspect().unwrap() - (19.5 / 9.0)).abs() < 1e-6);
        meta.clear_mobile_aspect();
        assert!(meta.take_viewport_changed());
        assert_eq!(meta.mobile_aspect(), None);
    }

    #[test]
    fn wic_jpeg_encoder_encodes_exact_and_letterboxed_frames() {
        let _com = ComApartment::init();
        let mut encoder = WicJpegEncoder::new().expect("WIC imaging factory should initialize");

        // 1:1 1600x600 cluster frame
        let bgra_cluster = vec![0x40u8; 1600 * 600 * 4];
        let mut out = Vec::new();
        encoder.encode(&bgra_cluster, 1600, 600, 1600, 600, CLUSTER_JPEG_QUALITY, &mut out).unwrap();
        assert!(out.starts_with(&[0xFF, 0xD8]));
        assert!(out.ends_with(&[0xFF, 0xD9]));
        let decoded = image::load_from_memory(&out).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (1600, 600));

        // Scaled + letterboxed 800x600 -> 1280x720 cabin frame
        let bgra_cabin = vec![0x90u8; 800 * 600 * 4];
        encoder.encode(&bgra_cabin, 800, 600, 1280, 720, CABIN_JPEG_QUALITY, &mut out).unwrap();
        assert!(out.starts_with(&[0xFF, 0xD8]));
        let decoded = image::load_from_memory(&out).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (1280, 720));
    }

    #[test]
    fn shared_disconnect_releases_viewers_and_close_wakes_waiters() {
        let shared = Arc::new(Shared {
            viewers: AtomicUsize::new(0),
            closed: AtomicBool::new(false),
            picture: Mutex::new(Picture::default()),
            picture_ready: Condvar::new(),
        });
        assert!(!shared.has_viewers());
        shared.viewers.fetch_add(1, Ordering::AcqRel);
        assert!(shared.has_viewers());

        // A waiter blocked on `picture_ready` wakes cleanly when `close()` fires.
        let waiter = {
            let shared = shared.clone();
            std::thread::spawn(move || {
                let mut guard = shared.picture.lock().unwrap();
                while !shared.closed.load(Ordering::Acquire) && guard.sequence == 0 {
                    guard = shared.picture_ready.wait(guard).unwrap();
                }
                shared.viewers.fetch_sub(1, Ordering::AcqRel);
                shared.closed.load(Ordering::Acquire)
            })
        };
        std::thread::sleep(Duration::from_millis(10));
        shared.close();
        assert!(waiter.join().unwrap());
        assert!(!shared.has_viewers());
    }
}
