local obs = obslua

local ok_ffi, ffi = pcall(require, "ffi")
local CREATE_NO_WINDOW = 0x08000000

local bot_dir = ""
local node_path = "node.exe"
local auto_start = true
local proc_handle = nil
local thread_handle = nil
local kernel32 = nil

if ok_ffi then
    pcall(ffi.cdef, [[
        typedef struct {
            uint32_t cb;
            char*    lpReserved;
            char*    lpDesktop;
            char*    lpTitle;
            uint32_t dwX;
            uint32_t dwY;
            uint32_t dwXSize;
            uint32_t dwYSize;
            uint32_t dwXCountChars;
            uint32_t dwYCountChars;
            uint32_t dwFillAttribute;
            uint32_t dwFlags;
            uint16_t wShowWindow;
            uint16_t cbReserved2;
            void*    lpReserved2;
            void*    hStdInput;
            void*    hStdOutput;
            void*    hStdError;
        } GWB_STARTUPINFOA;

        typedef struct {
            void*    hProcess;
            void*    hThread;
            uint32_t dwProcessId;
            uint32_t dwThreadId;
        } GWB_PROCESS_INFORMATION;

        int CreateProcessA(
            const char* lpApplicationName,
            char* lpCommandLine,
            void* lpProcessAttributes,
            void* lpThreadAttributes,
            int bInheritHandles,
            uint32_t dwCreationFlags,
            void* lpEnvironment,
            const char* lpCurrentDirectory,
            GWB_STARTUPINFOA* lpStartupInfo,
            GWB_PROCESS_INFORMATION* lpProcessInformation
        );
        int TerminateProcess(void* hProcess, uint32_t uExitCode);
        int CloseHandle(void* hObject);
        uint32_t GetLastError(void);
    ]])
    local ok_lib, lib = pcall(ffi.load, "kernel32")
    if ok_lib then
        kernel32 = lib
    end
end

local function normalize_win_dir(p)
    if not p or p == "" then return "" end
    p = p:gsub("/", "\\")
    if p:sub(-1) == "\\" then
        p = p:sub(1, -2)
    end
    return p
end

local function stop_bot()
    if not ok_ffi or not kernel32 then return end
    if proc_handle ~= nil then
        pcall(kernel32.TerminateProcess, proc_handle, 0)
        pcall(kernel32.CloseHandle, proc_handle)
        proc_handle = nil
    end
    if thread_handle ~= nil then
        pcall(kernel32.CloseHandle, thread_handle)
        thread_handle = nil
    end
    obs.script_log(obs.LOG_INFO, "[Twitch Giveaway Bot] Бот остановлен.")
end

local function start_bot()
    if not ok_ffi or not kernel32 then
        obs.script_log(obs.LOG_ERROR, "[Twitch Giveaway Bot] LuaJIT FFI / kernel32.dll недоступны. Запустите бота через start.bat.")
        return false
    end

    stop_bot()

    local dir = normalize_win_dir(bot_dir)
    local server_script = dir .. "\\src\\server.js"
    local exe = (node_path and node_path ~= "") and node_path or "node.exe"
    local cmd = string.format('"%s" "%s"', exe, server_script)

    local cmd_buf = ffi.new("char[?]", #cmd + 1, cmd)
    local si = ffi.new("GWB_STARTUPINFOA")
    si.cb = ffi.sizeof(si)
    local pi = ffi.new("GWB_PROCESS_INFORMATION")

    local ok = kernel32.CreateProcessA(
        nil,
        cmd_buf,
        nil,
        nil,
        0,
        CREATE_NO_WINDOW,
        nil,
        dir,
        si,
        pi
    )

    if ok == 0 then
        local err = kernel32.GetLastError()
        obs.script_log(
            obs.LOG_ERROR,
            string.format("[Twitch Giveaway Bot] Не удалось запустить процесс (код %d). Проверьте путь к node.exe: %s", tonumber(err), cmd)
        )
        return false
    end

    proc_handle = pi.hProcess
    thread_handle = pi.hThread
    obs.script_log(
        obs.LOG_INFO,
        string.format("[Twitch Giveaway Bot] Запущен тихо в фоне (PID %d). Панель: http://127.0.0.1:3737/", tonumber(pi.dwProcessId))
    )
    return true
end

local function on_restart_clicked(props, prop)
    start_bot()
    return true
end

local function on_stop_clicked(props, prop)
    stop_bot()
    return true
end

function script_description()
    return [[
<h3>Twitch Giveaway Bot — автозапуск</h3>
<p>Тихо запускает локального бота розыгрышей при открытии OBS (без окна консоли) и останавливает его при закрытии OBS.</p>
<p><b>Док-панель управления:</b> <code>http://127.0.0.1:3737/</code><br>
<b>Оверлей (Браузер, 640×300):</b> <code>http://127.0.0.1:3737/overlay</code></p>
]]
end

function script_defaults(settings)
    obs.obs_data_set_default_string(settings, "node_path", "node.exe")
    obs.obs_data_set_default_bool(settings, "auto_start", true)
end

function script_properties()
    local props = obs.obs_properties_create()
    obs.obs_properties_add_text(props, "node_path", "Путь к node.exe", obs.OBS_TEXT_DEFAULT)
    obs.obs_properties_add_bool(props, "auto_start", "Запускать бота автоматически при открытии OBS")
    obs.obs_properties_add_button(props, "btn_restart", "Запустить / Перезапустить бота", on_restart_clicked)
    obs.obs_properties_add_button(props, "btn_stop", "Остановить бота", on_stop_clicked)
    return props
end

function script_update(settings)
    node_path = obs.obs_data_get_string(settings, "node_path")
    if node_path == "" then node_path = "node.exe" end
    auto_start = obs.obs_data_get_bool(settings, "auto_start")
end

function script_load(settings)
    bot_dir = script_path()
    script_update(settings)
    if auto_start then
        start_bot()
    end
end

function script_unload()
    stop_bot()
end
