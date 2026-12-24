//! Frames from the WestPlay app (both the main cabin screen and the digital instrument cluster).
//!
//! Each channel publishes frames in its own named shared D3D11 texture guarded by a keyed mutex. We open it by
//! name and copy each new frame into a local texture with a zero timeout so the game's render thread never stalls.

use std::sync::atomic::Ordering;

use westplay_shared::cluster::{CLUSTER_HEIGHT, CLUSTER_WIDTH, cluster_texture_name};
use westplay_shared::{FRAME_KEY, HostBlock, SCREEN_HEIGHT, SCREEN_WIDTH, frame_texture_name};
use windows::Win32::Foundation::E_INVALIDARG;
use windows::Win32::Graphics::Direct3D11::{
    D3D11_BIND_SHADER_RESOURCE, D3D11_BOX, D3D11_TEXTURE2D_DESC, D3D11_USAGE_DEFAULT, ID3D11Device, ID3D11Device1,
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

    /// Synchronizes the local texture from the app's shared texture (non-blocking keyed mutex acquire + GPU copy).
    /// Intended to run once per frame at the `Present` boundary so mid-frame `PSSetShaderResources` draws never hit
    /// cross-process keyed mutexes or trigger implicit D3D11 flushes.
    ///
    /// # Safety
    /// On the game's render thread, with its live device and immediate context.
    pub unsafe fn sync(&mut self, device: &ID3D11Device, context: &ID3D11DeviceContext) {
        // SAFETY: the device and context are the game's, alive through its frame (the caller's contract); the
        // shared texture is copied only while its keyed mutex is held, and released at once.
        unsafe {
            let Some(host) = bridge::get().map(|b| &b.host) else { return };
            if !bridge::host_alive() {
                return;
            }

            let generation = self.kind.generation(host);
            if generation == 0 {
                return;
            }
            if generation != self.generation {
                self.open(device, generation);
            }

            let Some((shared, mutex)) = self.shared.as_ref() else { return };
            let Some(local) = self.local.as_ref() else { return };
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
        }
    }

    /// Returns the last successfully synced `(generation, sequence)` pair (`(0, 0)` until opened & copied).
    #[inline]
    pub fn synced_version(&self) -> (u32, u64) {
        if self.has_frame { (self.generation, self.last_sequence) } else { (self.generation, 0) }
    }

    /// Returns the latest locally synchronized frame texture and its sequence number without touching any
    /// cross-process keyed mutex.
    #[inline]
    pub fn latest(&self) -> Option<(&ID3D11Texture2D, u64)> {
        self.has_frame.then_some((self.local.as_ref()?, self.last_sequence))
    }

    /// Picks up a new frame if the app published one. Returns a borrow of the latest local frame (B8G8R8A8,
    /// typeless) and a version that changes with every new frame, or `None` when the app is not running or has
    /// not delivered a frame yet.
    ///
    /// # Safety
    /// On the game's render thread, with its live device and immediate context.
    #[allow(dead_code)]
    pub unsafe fn update(
        &mut self,
        device: &ID3D11Device,
        context: &ID3D11DeviceContext,
    ) -> Option<(&ID3D11Texture2D, u64)> {
        // SAFETY: delegated to `sync` under the same contract.
        unsafe { self.sync(device, context) };
        self.latest()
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
            if let Err(problem) =
                frame_fits(desc.Width, desc.Height, expected_w, expected_h, desc.Format, desc.SampleDesc.Count)
            {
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

/// Copies a `width x base_height` source texture into a `width x dst_height` destination texture, repeating
/// the source's bottom row into `base_height..dst_height`. For `extra > 4`, uses a small `TYPELESS` scratch
/// strip to ping-pong exponentially (`dst <-> strip`, never copying a subresource onto itself), cutting GPU
/// `CopySubresourceRegion` calls from up to 63 down to at most 11 with bit-identical output.
///
/// # Safety
/// `context`, `device`, `dst`, and `src` are live D3D11 objects on the same device (render thread), `src` is
/// `width x base_height`, `dst` is `width x dst_height` with `dst_height >= base_height >= 1`, and any cached
/// `strip` belongs to `device` with width `width` and height `strip_max_rows`.
#[allow(clippy::too_many_arguments)]
pub unsafe fn copy_with_bottom_repeat(
    context: &ID3D11DeviceContext,
    device: &ID3D11Device,
    dst: &ID3D11Texture2D,
    src: &ID3D11Texture2D,
    width: u32,
    base_height: u32,
    dst_height: u32,
    strip: &mut Option<ID3D11Texture2D>,
    strip_max_rows: u32,
) {
    // SAFETY: caller guarantees live same-device resources and valid bounds.
    unsafe {
        context.CopySubresourceRegion(dst, 0, 0, 0, 0, src, 0, None);
        let extra = dst_height.saturating_sub(base_height);
        if extra == 0 {
            return;
        }
        let bottom_row =
            D3D11_BOX { left: 0, top: base_height - 1, front: 0, right: width, bottom: base_height, back: 1 };
        if extra <= 4 {
            for row in base_height..dst_height {
                context.CopySubresourceRegion(dst, 0, 0, row, 0, src, 0, Some(&bottom_row));
            }
            return;
        }
        if strip.is_none() {
            let desc = D3D11_TEXTURE2D_DESC {
                Width: width,
                Height: strip_max_rows.max(1),
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_B8G8R8A8_TYPELESS,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                Usage: D3D11_USAGE_DEFAULT,
                BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
                CPUAccessFlags: 0,
                MiscFlags: 0,
            };
            let mut tex = None;
            if device.CreateTexture2D(&desc, None, Some(&mut tex)).is_ok() {
                *strip = tex;
            }
        }
        let Some(strip_tex) = strip.as_ref() else {
            for row in base_height..dst_height {
                context.CopySubresourceRegion(dst, 0, 0, row, 0, src, 0, Some(&bottom_row));
            }
            return;
        };

        // Seed row `base_height`, so `dst` now holds 2 identical bottom rows (`base_height - 1 ..= base_height`).
        context.CopySubresourceRegion(dst, 0, 0, base_height, 0, src, 0, Some(&bottom_row));
        let mut filled = 1u32;
        while filled < extra {
            let remaining = extra - filled;
            if remaining == 1 {
                context.CopySubresourceRegion(dst, 0, 0, base_height + filled, 0, src, 0, Some(&bottom_row));
                break;
            }
            let batch = (filled + 1).min(remaining).min(strip_max_rows);
            let dst_src_box = D3D11_BOX {
                left: 0,
                top: base_height - 1,
                front: 0,
                right: width,
                bottom: base_height - 1 + batch,
                back: 1,
            };
            context.CopySubresourceRegion(strip_tex, 0, 0, 0, 0, dst, 0, Some(&dst_src_box));
            let strip_box = D3D11_BOX { left: 0, top: 0, front: 0, right: width, bottom: batch, back: 1 };
            context.CopySubresourceRegion(dst, 0, 0, base_height + filled, 0, strip_tex, 0, Some(&strip_box));
            filled += batch;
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
        assert!(
            frame_fits(SCREEN_WIDTH, SCREEN_HEIGHT, SCREEN_WIDTH, SCREEN_HEIGHT, DXGI_FORMAT_R8G8B8A8_UNORM, 1)
                .is_err()
        );
        assert!(frame_fits(SCREEN_WIDTH, SCREEN_HEIGHT, SCREEN_WIDTH, SCREEN_HEIGHT, format, 4).is_err());
    }
}
