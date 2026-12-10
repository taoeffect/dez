mod app_frames;
mod bundled_tools;
mod commands;
mod confinement;
mod copilot;
mod http_bridge;
mod idle;
mod key_store;
mod native_error;
mod notification;
mod persistence;
#[cfg(target_os = "linux")]
mod session_bus;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // The compositor counts the idle timeout from the start of the watch, so
    // it starts with the app: the first reply that ends already has an idle
    // time (see idle.rs).
    #[cfg(target_os = "linux")]
    idle::watch_wayland_idle();
    // The webview may call only what capabilities/default.json allows. Add a
    // permission there for each new plugin, or plugin or core command, that
    // the frontend calls. Why each extra permission is there:
    // - core:window:allow-close: File › Quit on Linux.
    // - core:window:allow-set-size, -set-position, -maximize, -show, and
    //   -set-focus: the window restore at startup (the window starts hidden).
    // - opener:default: `openUrl` for links, and `revealItemInDir` (no path
    //   scope) for the "Conversation saved" toast.
    // - opener:allow-open-path, scoped to $HOME/.config/dez (Open Dez
    //   Folder), to the folder of each app, of the user and built-in
    //   (the Open Folder of Settings › Apps), and to the work folder of each
    //   conversation (Open Work Folder of the tab menu). `*` matches one
    //   name only, and the scope check follows links, so a link in `apps/`
    //   or `work/` to another place does not open.
    // - dialog:allow-save and fs:allow-write-text-file, with no static fs
    //   scope: Save As Markdown, which has no Rust command. The save dialog
    //   adds the picked path to the fs scope at run time, so the webview can
    //   write only files that the user picked. The app command
    //   `export_file` (the Export of an asset) checks its target against the
    //   same scope.
    // - store:default: the store plugin is installed but not used. App state,
    //   prompts, conversations, and keys use persistence.rs and key_store.rs.
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        // The scheme of the app frames, with their guards (app_frames.rs).
        .plugin(app_frames::plugin())
        .manage(reqwest::Client::new())
        .manage(http_bridge::HttpStreamState::new())
        .manage(bundled_tools::ToolRuns::default())
        // The frontend invokes these only from the `dez.native/*` selectors in
        // src/controller/native.ts. App commands need no capability entry:
        // build.rs declares no app command list, so the webview may call each
        // command registered here. Keep them a thin, generic OS interface, not
        // an API per feature: reuse or widen a command (such as
        // `load_app_file` and `save_app_file`, text or bytes at a path of a
        // file root) before you add a near-copy, so that most frontend
        // features need no Rust change.
        .invoke_handler(tauri::generate_handler![
            commands::get_provider_secret,
            commands::get_copilot_chat_token,
            commands::save_provider_secret,
            commands::delete_provider_secret,
            commands::get_configured_provider_ids,
            http_bridge::http_request,
            http_bridge::stream_http,
            http_bridge::cancel_http_stream,
            http_bridge::download_app_file,
            commands::get_latest_release,
            commands::copilot_start_device_flow,
            commands::copilot_poll_device_flow,
            commands::save_conversation_file,
            commands::load_conversation_file,
            commands::list_conversation_files,
            commands::delete_conversation_file,
            commands::save_app_file,
            commands::load_app_file,
            commands::load_app_file_bytes,
            commands::delete_app_file,
            commands::create_folder,
            commands::move_app_file,
            commands::list_app_files,
            commands::list_file_tree,
            commands::get_app_dir,
            commands::export_file,
            commands::temp_folders,
            commands::canonical_path,
            commands::dragged_file_paths,
            commands::is_window_fullscreen,
            commands::gdk_backend,
            commands::open_devtools,
            notification::show_notification,
            idle::user_idle_ms,
            bundled_tools::run_bundled_tool,
            bundled_tools::cancel_bundled_tool,
            bundled_tools::write_bundled_tool_input,
        ]);
    // Only the app handle gives Tauri's resource dir, and the file commands
    // of its root (`FileRoot::Resource`) run with no handle: keep it before
    // any command can run. A Builder takes one setup closure, so the macOS
    // part is here too.
    let builder = builder.setup(|app| {
        use tauri::Manager;
        match app.path().resource_dir() {
            Ok(dir) => persistence::set_resource_dir(dir),
            Err(error) => eprintln!("Failed to find the folder of the files that Dez ships: {error}"),
        }
        // macOS brings the app to the front when it starts, and with it each
        // window that is visible at that time. The main window starts hidden
        // (`visible: false`), and the frontend shows it about a second later
        // (`dez.controller/window/restore`). On macOS 14+ the system can
        // refuse that later request to come to the front, so Dez stayed
        // behind other apps. So on macOS the window shows here, at launch, at
        // its default size and place, and the restore moves it to the saved
        // geometry. tao's `window_activation_hack` (app_state.rs) says the
        // same: show windows when the app starts (`StartCause::Init`, when
        // `setup` runs).
        // https://developer.apple.com/documentation/appkit/passing-control-from-one-app-to-another-with-cooperative-activation
        #[cfg(target_os = "macos")]
        if let Some(window) = app.get_webview_window("main") {
            // The restore shows the window too, so a failure here is not fatal.
            if let Err(error) = window.show() {
                eprintln!("Failed to show the main window at launch: {error}");
            }
        }
        Ok(())
    });
    // Reads tauri.conf.json, whose `"csp": null` is on purpose during
    // development. Its `assetProtocol` scope lets the webview show any file
    // by `convertFileSrc` URLs: the stored images and clips, the temp copies
    // of clips, and the dropped files that Dez links in place, which can be
    // anywhere (see the `protocol-asset` comment in Cargo.toml).
    //
    // Its `"dragDropEnabled": false` turns Tauri's native file drop off, so
    // HTML5 drops with the dropped files reach the page. On macOS the native
    // drop would take every drag, text too, so it stays off there. On Linux,
    // tauri.linux.conf.json turns it on: WebKitGTK gives the page no `File`
    // for a file dropped from a file manager, only its `file://` URI as text
    // (WebKit bug 323277), so the frontend reads the paths of the native drop
    // event (`dez.controller/images/watchFileDrops`). wry on Linux takes only
    // drags that carry a URI list, so text dragged in the editor still
    // reaches the page. The Linux file replaces the whole `windows` list
    // (JSON merge patch), so its main window must match the one in
    // tauri.conf.json except for `dragDropEnabled` (see the test below).
    // Do not build the window in `setup` instead: with the native drop on, a
    // window built there stays on about:blank under WebDriver automation.
    // https://bugs.webkit.org/show_bug.cgi?id=323277
    builder
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        // The hook of the quit: `Exit` is the last event before the event
        // loop ends the process, which drops no task. A bundled tool that
        // runs then must be stopped here, or it goes on with no app
        // (`stop_all_runs`).
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                bundled_tools::stop_all_runs(app);
            }
        });
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    fn main_window(config: &str) -> serde_json::Map<String, Value> {
        let config: Value = serde_json::from_str(config).expect("config is JSON");
        let windows = config["app"]["windows"].as_array().expect("windows list");
        assert_eq!(windows.len(), 1, "one window");
        windows[0].as_object().expect("window object").clone()
    }

    #[test]
    fn linux_main_window_differs_only_in_drag_drop() {
        let mut base = main_window(include_str!("../tauri.conf.json"));
        let mut linux = main_window(include_str!("../tauri.linux.conf.json"));
        assert_eq!(base.remove("dragDropEnabled"), Some(Value::Bool(false)));
        assert_eq!(linux.remove("dragDropEnabled"), Some(Value::Bool(true)));
        assert_eq!(base, linux);
    }
}
