// Codex can run shell commands and read its own environment, so it only gets the
// variables it needs to start, find its login, and reach the network.
const ALLOWED_ENV = new Set([
  // Executable lookup and shell
  "PATH", "PATHEXT", "SHELL", "COMSPEC", "PSMODULEPATH",
  // Windows system locations
  "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "OS", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS",
  "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432",
  "COMMONPROGRAMFILES", "COMMONPROGRAMFILES(X86)", "COMMONPROGRAMW6432",
  // User profile, where the ChatGPT login lives
  "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "CODEX_HOME",
  "USER", "USERNAME", "USERDOMAIN", "LOGNAME", "COMPUTERNAME",
  "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_RUNTIME_DIR",
  // Temporary files and locale
  "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "TZ",
  // Proxies and custom certificates
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
  "SSL_CERT_FILE", "SSL_CERT_DIR", "CODEX_CA_CERTIFICATE",
]);

export function buildCodexEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // Windows variable names are case-insensitive ("Path", "SystemRoot").
  return Object.fromEntries(Object.entries(source).filter(([name, value]) => value !== undefined && ALLOWED_ENV.has(name.toUpperCase())));
}

export function buildCodexArgs(write: boolean): string[] {
  // --ask-for-approval is a top-level option; codex rejects it after "exec".
  return write
    ? ["--ask-for-approval", "never", "exec", "--sandbox", "workspace-write", "-"]
    : ["exec", "--sandbox", "read-only", "-"];
}
