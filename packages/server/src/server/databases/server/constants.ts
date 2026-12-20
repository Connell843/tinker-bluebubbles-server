import { defaultSocketPort, isBeta } from "@server/edition";


export enum AutoStartMethods {
    None = "none",
    Unset = "unset",
    LoginItem = "login-item",
    LaunchAgent = "launch-agent"
}

export enum ProxyServices {
    Cloudflare = "cloudflare",
    Ngrok = "ngrok",
    Zrok = "zrok",
    DynamicDNS = "dynamic-dns",
    LanURL = "lan-url"
}

// 1234 for the stable edition; the beta edition defaults to 1235 so both can run on one Mac
export const DEFAULT_SOCKET_PORT = defaultSocketPort;
export const DEFAULT_DB_ITEMS: { [key: string]: () => any } = {
    tutorial_is_done: () => 0,
    socket_port: () => DEFAULT_SOCKET_PORT,
    server_address: () => "",
    ngrok_key: () => "",
    ngrok_protocol: () => "http",
    ngrok_region: () => "us",
    ngrok_custom_domain: () => "",
    use_custom_certificate: () => 0,
    password: () => "",
    auto_caffeinate: () => 0,
    auto_start: () => 0,
    auto_start_method: () => AutoStartMethods.None,
    proxy_service: () => ProxyServices.Cloudflare,
    encrypt_coms: () => 0,
    hide_dock_icon: () => 0,
    last_fcm_restart: () => 0,
    start_via_terminal: () => 0,
    // The beta edition never checks: the only updates it would find are official releases, which aren't the beta
    check_for_updates: () => (isBeta ? 0 : 1),
    auto_install_updates: () => 0,
    enable_private_api: () => 0,
    enable_ft_private_api: () => 0,
    use_oled_dark_mode: () => 0,
    db_poll_interval: () => 1000,
    dock_badge: () => 1,
    start_minimized: () => 0,
    headless: () => 0,
    disable_gpu: () => 0,
    private_api_mode: (): "process-dylib" => "process-dylib",
    // String because we don't handle actual integers well.
    // That needs to change... at another time.
    // 0.0 to prevent parsing as a boolean
    start_delay: () => "0.0",
    facetime_calling: () => 0,
    zrok_token: () => "",
    zrok_reserve_tunnel: () => 0,
    zrok_reserved_name: () => "",
    zrok_reserved_token: () => "",
    landing_page_path: () => "",
    open_findmy_on_startup: () => 1,
    auto_lock_mac: () => 0,
    // Keep a copy of each message so it can still be read after it is unsent (SavedMessageService)
    save_unsent_messages: () => 1,
    saved_unsent_days: () => 30,
    // Record when someone types in a chat but sends nothing within this many minutes (TypingTrackerService)
    track_abandoned_typing: () => 1,
    abandoned_typing_minutes: () => 5,
};
