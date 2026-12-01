//! Frames from the WestPlay app (both the main cabin screen and the digital instrument cluster).
//!
//! Each channel publishes frames in its own named shared D3D11 texture guarded by a keyed mutex. We open it by
//! name and copy each new frame into a local texture with a zero timeout so the game's render thread never stalls.

use std::sync::atomic::Ordering;

use westplay_shared::cluster::{CLUSTER_HEIGHT, CLUSTER_WIDTH, cluster_texture_name};
use westplay_shared::{FRAME_KEY, HostBlock, SCREEN_HEIGHT, SCREEN_WIDTH, frame_texture_name};
use windows::Win32::Foundation::E_INVALIDARG;
use windows::Win32::Graphics::Direct3D11::{
    D3D11_BIND_SHADER_RESOURCE, D3D11_TEXTURE2D_DESC, D3D11_USAGE_DEFAULT, ID3D11Device, ID3D11Device1,
    ID3D11DeviceContext, ID3D11Texture2D,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_FORMAT, DXGI_FORMAT_B8G8R8A8_TYPELESS, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC,
};
use windows::Win32::Graphics::Dxgi::{DXGI_SHARED_RESOURCE_READ, DXGI_SHARED_RESOURCE_WRITE, IDXGIKeyedMutex};
use windows::core::{HSTRING, Interface};

use crate::{bridge, log};

/// Which shared-frame stream a [`FrameSource`] reads from.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum StreamKind {
    #[default]
    Cabin,
    Cluster,
}

impl StreamKind {
    fn expected_size(self) -> (u32, u32) {
        match self {
            Self::Cabin => (SCREEN_WIDTH, SCREEN_HEIGHT),
            Self::Cluster => (CLUSTER_WIDTH, CLUSTER_HEIGHT),
        }
    }

    fn texture_name(self, generation: u32) -> String {
        match self {
            Self::Cabin => frame_texture_name(generation),
            Self::Cluster => cluster_texture_name(generation),
        }
    }

    fn generation(self, host: &HostBlock) -> u32 {
        match self {
            Self::Cabin => host.frame_generation.load(Ordering::Acquire),
            Self::Cluster => host.cluster_generation.load(Ordering::Acquire),
        }
    }

    fn sequence(self, host: &HostBlock) -> u64 {
        match self {
            Self::Cabin => host.frame_seq.load(Ordering::Acquire),
            Self::Cluster => host.cluster_seq.load(Ordering::Acquire),
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Cabin => "frame",
            Self::Cluster => "cluster-frame",
        }
    }
}

#[derive(Default)]
pub struct FrameSource {
    kind: StreamKind,
    generation: u32,
    shared: Option<(ID3D11Texture2D, IDXGIKeyedMutex)>,
    local: Option<ID3D11Texture2D>,
    last_sequence: u64,
    has_frame: bool,
}

impl FrameSource {
    pub fn for_stream(kind: StreamKind) -> Self {
        Self { kind, ..Self::default() }
    }

    /// Picks up a new frame if the app published one. Returns the latest frame (B8G8R8A8, typeless) and a
    /// version that changes with every new frame, or `None` when the app is not running or has not
    /// delivered a frame yet.
    ///
    /// # Safety
    /// On the game's render thread, with its live device and immediate context.
    pub unsafe fn update(
        &mut self,
        device: &ID3D11Device,
        context: &ID3D11DeviceContext,
    ) -> Option<(ID3D11Texture2D, u64)> {
        // SAFETY: the device and context are the game's, alive through its frame (the caller's contract); the
        // shared texture is copied only while its keyed mutex is held, and released at once.
        unsafe {
            let host = &bridge::get()?.host;
            if !bridge::host_alive() {
                return None;
            }

            let generation = self.kind.generation(host);
            if generation == 0 {
                return None;
            }
            if generation != self.generation {
                self.open(device, generation);
            }

            let (shared, mutex) = self.shared.as_ref()?;
            let local = self.local.as_ref()?;
            let sequence = self.kind.sequence(host);
            if sequence != self.last_sequence {
                // Zero timeout: never stall the game's render thread. `AcquireSync` reports a timeout as a
                // success code, so compare the raw HRESULT.
                let acquired = (Interface::vtable(mutex).AcquireSync)(mutex.as_raw(), FRAME_KEY, 0);
                if acquired.0 == 0 {
                    context.CopyResource(local, shared);
                    let _ = mutex.ReleaseSync(FRAME_KEY);
                    self.last_sequence = sequence;
                    self.has_frame = true;
                }
            }
            self.has_frame.then(|| (local.clone(), self.last_sequence))
        }
    }

    /// # Safety
    /// As [`Self::update`]: the game's live device, on its render thread.
    unsafe fn open(&mut self, device: &ID3D11Device, generation: u32) {
        // SAFETY: the game's live device (the caller's contract).
        unsafe {
            self.generation = generation;
            self.shared = None;
            self.local = None;
            self.has_frame = false;
            self.last_sequence = 0;
            let label = self.kind.label();
            match self.try_open(device, generation) {
                Ok(()) => log!("{label}: opened shared texture generation {generation}"),
                Err(e) => log!("{label}: cannot open shared texture generation {generation}: {e}"),
            }
        }
    }

    /// # Safety
    /// As [`Self::update`]: the game's live device, on its render thread.
    unsafe fn try_open(&mut self, device: &ID3D11Device, generation: u32) -> windows::core::Result<()> {
        // SAFETY: the game's live device (the caller's contract); the descriptions are locals, and the shared texture
        // is refused unless it's the frame the screens are made for.
        unsafe {
            let device1: ID3D11Device1 = device.cast()?;
            let name = HSTRING::from(self.kind.texture_name(generation));
            let shared: ID3D11Texture2D =
                device1.OpenSharedResourceByName(&name, (DXGI_SHARED_RESOURCE_READ | DXGI_SHARED_RESOURCE_WRITE).0)?;
            let mutex: IDXGIKeyedMutex = shared.cast()?;
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            shared.GetDesc(&mut desc);
            let (expected_w, expected_h) = self.kind.expected_size();
            if let Err(problem) = frame_fits(desc.Width, desc.Height, expected_w, expected_h, desc.Format, desc.SampleDesc.Count) {
                return Err(windows::core::Error::new(E_INVALIDARG, format!("refused: {problem}")));
            }

            // Typeless so it can be copied into the screen texture, which the game loads as B8G8R8A8 sRGB.
            let local_desc = D3D11_TEXTURE2D_DESC {
                Width: desc.Width,
                Height: desc.Height,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_B8G8R8A8_TYPELESS,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                Usage: D3D11_USAGE_DEFAULT,
                BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
                CPUAccessFlags: 0,
                MiscFlags: 0,
            };
            let mut local = None;
            device.CreateTexture2D(&local_desc, None, Some(&mut local))?;
            let local = local.ok_or_else(windows::core::Error::empty)?;
            self.shared = Some((shared, mutex));
            self.local = Some(local);
            Ok(())
        }
    }
}

/// Whether a shared texture matches the expected stream dimensions and format.
fn frame_fits(
    width: u32,
    height: u32,
    expected_w: u32,
    expected_h: u32,
    format: DXGI_FORMAT,
    samples: u32,
) -> Result<(), String> {
    if (width, height) != (expected_w, expected_h) {
        return Err(format!("{width} x {height}, not {expected_w} x {expected_h}"));
    }
    if format != DXGI_FORMAT_B8G8R8A8_UNORM {
        return Err(format!("format {}, not B8G8R8A8", format.0));
    }
    if samples != 1 {
        return Err(format!("{samples} samples, not one"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_R8G8B8A8_UNORM;

    #[test]
    fn takes_only_the_frames_the_screens_are_made_for() {
        let format = DXGI_FORMAT_B8G8R8A8_UNORM;
        assert_eq!(frame_fits(SCREEN_WIDTH, SCREEN_HEIGHT, SCREEN_WIDTH, SCREEN_HEIGHT, format, 1), Ok(()));
        assert_eq!(frame_fits(CLUSTER_WIDTH, CLUSTER_HEIGHT, CLUSTER_WIDTH, CLUSTER_HEIGHT, format, 1), Ok(()));
        assert!(frame_fits(1920, 1080, SCREEN_WIDTH, SCREEN_HEIGHT, format, 1).is_err());
        assert!(frame_fits(SCREEN_WIDTH, SCREEN_HEIGHT, CLUSTER_WIDTH, CLUSTER_HEIGHT, format, 1).is_err());
        assert!(frame_fits(SCREEN_WIDTH, SCREEN_HEIGHT, SCREEN_WIDTH, SCREEN_HEIGHT, DXGI_FORMAT_R8G8B8A8_UNORM, 1).is_err());
        assert!(frame_fits(SCREEN_WIDTH, SCREEN_HEIGHT, SCREEN_WIDTH, SCREEN_HEIGHT, format, 4).is_err());
    }
}
