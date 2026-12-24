//! Desktop development window that mirrors the in-game cabin screen in real time.
//!
//! Renders the exact same DirectComposition visual tree that is captured for the game,
//! allowing the developer to interact with the UI using a standard desktop mouse, inspect
//! elements via Edge/Chromium DevTools (F12), and see Vite HMR updates live without
//! having to switch into the 3D cabin in-game.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use webview2_com::CursorChangedEventHandler;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC, ICoreWebView2, ICoreWebView2CompositionController,
    ICoreWebView2Controller,
};
use windows::UI::Composition::Desktop::DesktopWindowTarget;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::WinRT::Composition::ICompositorDesktopInterop;
use windows::Win32::UI::Input::KeyboardAndMouse::{VK_F5, VK_F12, VK_LEFT, VK_RIGHT};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{HSTRING, Interface, PCWSTR, w};

use crate::signin::{WM_MOUSELEAVE, forward_mouse_input};
use crate::webview::{OffscreenWebView, PageSize, Stage};

const CLASS: PCWSTR = w!("westplay-cabin-dev-window");
const DEFAULT_TITLE: &str = "WestPlay Cabin (Live In-Game Sync) - Press F12 for DevTools";

pub struct DevWindowOptions<'a> {
    pub title: &'a str,
    pub offset: (i32, i32),
    pub forward_cluster_keys: bool,
}

impl Default for DevWindowOptions<'_> {
    fn default() -> Self {
        Self { title: DEFAULT_TITLE, offset: (0, 0), forward_cluster_keys: false }
    }
}

thread_local! {
    static DEV_WINDOWS: RefCell<Vec<Rc<WindowState>>> = const { RefCell::new(Vec::new()) };
}

fn get_window_state(hwnd: HWND) -> Option<Rc<WindowState>> {
    DEV_WINDOWS.with(|wins| wins.borrow().iter().find(|w| w.hwnd == hwnd.0 as isize).cloned())
}

struct WindowState {
    hwnd: isize,
    _target: DesktopWindowTarget,
    composition: ICoreWebView2CompositionController,
    webview: ICoreWebView2,
    controller: ICoreWebView2Controller,
    page_size: PageSize,
    forward_cluster_keys: bool,
    cursor: Cell<windows::Win32::UI::WindowsAndMessaging::HCURSOR>,
    tracking: Cell<bool>,
}

pub struct DevWindow {
    window: HWND,
    composition: ICoreWebView2CompositionController,
    cursor_token: i64,
}

impl DevWindow {
    pub fn open(
        stage: &Stage,
        webview: &OffscreenWebView,
        width: u32,
        height: u32,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        Self::open_with(stage, webview, width, height, DevWindowOptions::default())
    }

    pub fn open_with(
        stage: &Stage,
        webview: &OffscreenWebView,
        width: u32,
        height: u32,
        options: DevWindowOptions<'_>,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        // SAFETY: `None` requests this process's own module handle, valid for its lifetime.
        let instance = unsafe { GetModuleHandleW(None)? };
        let class = WNDCLASSW {
            lpfnWndProc: Some(window_proc),
            hInstance: instance.into(),
            lpszClassName: CLASS,
            // SAFETY: system arrow cursor handle owned by Windows.
            hCursor: unsafe { LoadCursorW(None, IDC_ARROW)? },
            ..Default::default()
        };
        // SAFETY: `class` is initialized with a static class name and valid wndproc; duplicate registration is benign.
        unsafe { RegisterClassW(&class) };

        // Fixed window style: standard caption bar, minimize button, close button, but no resizing border
        // to prevent accidental aspect ratio distortion and ensure 1:1 pixel rendering.
        let style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX;

        let mut rect = RECT { left: 0, top: 0, right: width as i32, bottom: height as i32 };
        // SAFETY: `rect` is a local stack struct adjusted in place.
        unsafe {
            AdjustWindowRectEx(&mut rect, style, false, WINDOW_EX_STYLE(0))?;
        }
        let win_width = rect.right - rect.left;
        let win_height = rect.bottom - rect.top;

        // SAFETY: plain screen metric queries without pointers.
        let (screen_width, screen_height) = unsafe { (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) };
        let max_x = (screen_width - win_width).max(0);
        let max_y = (screen_height - win_height).max(0);
        let x = (max_x / 2 + options.offset.0).clamp(0, max_x);
        let y = (max_y / 2 + options.offset.1).clamp(0, max_y);
        let title = HSTRING::from(options.title);

        // SAFETY: `CLASS` was registered above and `title` lives through the call.
        let window = unsafe {
            CreateWindowExW(
                WINDOW_EX_STYLE(0),
                CLASS,
                &title,
                style | WS_VISIBLE,
                x,
                y,
                win_width,
                win_height,
                None,
                None,
                Some(instance.into()),
                None,
            )?
        };

        // Accurately adjust window size so the client area is strictly width x height on any DPI.
        let mut client_rect = RECT::default();
        let mut win_rect = RECT::default();
        // SAFETY: `window` was created above on this thread; `client_rect` and `win_rect` are locals.
        let have_rects =
            unsafe { GetClientRect(window, &mut client_rect).is_ok() && GetWindowRect(window, &mut win_rect).is_ok() };
        if have_rects {
            let current_w = client_rect.right - client_rect.left;
            let current_h = client_rect.bottom - client_rect.top;
            let border_w = (win_rect.right - win_rect.left) - current_w;
            let border_h = (win_rect.bottom - win_rect.top) - current_h;
            if current_w != width as i32 || current_h != height as i32 {
                let adjusted_w = width as i32 + border_w;
                let adjusted_h = height as i32 + border_h;
                let adj_max_x = (screen_width - adjusted_w).max(0);
                let adj_max_y = (screen_height - adjusted_h).max(0);
                let adj_x = (adj_max_x / 2 + options.offset.0).clamp(0, adj_max_x);
                let adj_y = (adj_max_y / 2 + options.offset.1).clamp(0, adj_max_y);
                // SAFETY: `window` is alive on this thread.
                let _ = unsafe {
                    SetWindowPos(window, None, adj_x, adj_y, adjusted_w, adjusted_h, SWP_NOZORDER | SWP_NOACTIVATE)
                };
            }
        }

        let compositor = stage.compositor();
        // SAFETY: `window` is alive on this STA thread which owns `compositor`'s dispatcher queue.
        let target =
            unsafe { compositor.cast::<ICompositorDesktopInterop>()?.CreateDesktopWindowTarget(window, false)? };
        target.SetRoot(stage.root())?;

        let composition: ICoreWebView2CompositionController = webview.composition().clone();
        let controller: ICoreWebView2Controller = composition.cast()?;
        let core_webview: ICoreWebView2 = webview.webview().clone();

        let state = Rc::new(WindowState {
            hwnd: window.0 as isize,
            _target: target,
            composition: composition.clone(),
            webview: core_webview,
            controller,
            page_size: stage.page_size(),
            forward_cluster_keys: options.forward_cluster_keys,
            // SAFETY: system arrow cursor handle owned by Windows.
            cursor: Cell::new(unsafe { LoadCursorW(None, IDC_ARROW)? }),
            tracking: Cell::new(false),
        });

        // Track cursor changes from WebView2
        let state_for_cursor = state.clone();
        let mut cursor_token = 0;
        let cursor_handler = CursorChangedEventHandler::create(Box::new(move |sender, _| {
            if let Some(composition) = sender {
                let mut cursor = HCURSOR::default();
                // SAFETY: `composition` is WebView2's live sender; `cursor` is a local out-param.
                if unsafe { composition.Cursor(&mut cursor) }.is_ok() {
                    state_for_cursor.cursor.set(cursor);
                    if state_for_cursor.tracking.get() {
                        // SAFETY: `cursor` was just returned by WebView2.
                        unsafe { SetCursor(Some(cursor)) };
                    }
                }
            }
            Ok(())
        }));
        // SAFETY: `cursor_handler` and `cursor_token` are locals; WebView2 retains its own COM reference.
        unsafe {
            state.composition.add_CursorChanged(&cursor_handler, &mut cursor_token)?;
        }

        DEV_WINDOWS.with(|wins| wins.borrow_mut().push(state));

        Ok(Self { window, composition, cursor_token })
    }
}

impl Drop for DevWindow {
    fn drop(&mut self) {
        let hwnd = self.window.0 as isize;
        DEV_WINDOWS.with(|wins| wins.borrow_mut().retain(|w| w.hwnd != hwnd));
        // SAFETY: called on the STA thread that created `window` and registered `cursor_token`.
        unsafe {
            let _ = self.composition.remove_CursorChanged(self.cursor_token);
            if IsWindow(Some(self.window)).as_bool() {
                let _ = DestroyWindow(self.window);
            }
        }
    }
}

unsafe extern "system" fn window_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let Some(state) = get_window_state(window) else {
        // SAFETY: forwarding unhandled Win32 message arguments verbatim to `DefWindowProcW`.
        return unsafe { DefWindowProcW(window, message, wparam, lparam) };
    };

    match message {
        WM_SETFOCUS | WM_ACTIVATE => {
            // SAFETY: `state.controller` is live on this STA thread.
            let _ = unsafe { state.controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC) };
            // SAFETY: forwarding Win32 message arguments verbatim to `DefWindowProcW`.
            unsafe { DefWindowProcW(window, message, wparam, lparam) }
        }
        WM_SETCURSOR if (lparam.0 & 0xffff) as u32 == HTCLIENT => {
            // SAFETY: cursor handle is either the system arrow or one provided by WebView2.
            unsafe { SetCursor(Some(state.cursor.get())) };
            LRESULT(1)
        }
        WM_KEYDOWN => {
            if wparam.0 == VK_F12.0 as usize {
                // SAFETY: `state.webview` is live on this STA thread.
                let _ = unsafe { state.webview.OpenDevToolsWindow() };
                LRESULT(0)
            } else if wparam.0 == VK_F5.0 as usize {
                // SAFETY: `state.webview` is live on this STA thread.
                let _ = unsafe { state.webview.Reload() };
                LRESULT(0)
            } else if state.forward_cluster_keys
                && (lparam.0 & (1 << 30)) == 0
                && let Some(key) = cluster_dev_key(wparam.0)
            {
                let msg = HSTRING::from(format!(r#"{{"type":"devKey","key":"{key}"}}"#));
                // SAFETY: `state.webview` is live and `msg` lives through the call.
                let _ = unsafe { state.webview.PostWebMessageAsJson(&msg) };
                LRESULT(0)
            } else {
                // SAFETY: forwarding unhandled Win32 message arguments verbatim to `DefWindowProcW`.
                unsafe { DefWindowProcW(window, message, wparam, lparam) }
            }
        }
        WM_MOUSEMOVE | WM_LBUTTONDOWN | WM_LBUTTONUP | WM_RBUTTONDOWN | WM_RBUTTONUP | WM_MBUTTONDOWN
        | WM_MBUTTONUP | WM_XBUTTONDOWN | WM_XBUTTONUP | WM_MOUSEWHEEL | WM_MOUSEHWHEEL | WM_MOUSELEAVE => {
            // SAFETY: `window` is receiving this message and `state.composition` lives on this STA thread.
            unsafe {
                forward_mouse_input(
                    window,
                    &state.composition,
                    &state.tracking,
                    Some(state.page_size.get()),
                    message,
                    wparam,
                    lparam,
                );
            }
            LRESULT(0)
        }
        WM_DESTROY => {
            let hwnd = window.0 as isize;
            DEV_WINDOWS.with(|wins| wins.borrow_mut().retain(|w| w.hwnd != hwnd));
            LRESULT(0)
        }
        // SAFETY: forwarding unhandled Win32 message arguments verbatim to `DefWindowProcW`.
        _ => unsafe { DefWindowProcW(window, message, wparam, lparam) },
    }
}

fn cluster_dev_key(vk: usize) -> Option<&'static str> {
    match vk {
        0x49 => Some("I"),
        0x4C => Some("L"),
        0x52 => Some("R"),
        0x4D => Some("M"),
        x if x == VK_LEFT.0 as usize => Some("ArrowLeft"),
        x if x == VK_RIGHT.0 as usize => Some("ArrowRight"),
        _ => None,
    }
}
