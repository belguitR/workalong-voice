import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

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

export const READ_PROFILE = "voice-read";
export const EDIT_PROFILE = "voice-edit";

// The user's own Codex setup can include tools that control the PC or browser, and
// the file sandbox does not cover those, so nobody in a call may reach them.
export function buildCodexArgs(root: string, mcpServers = findMcpServers(root), secretFiles = findSecretFiles(root)): string[] {
  const args = ["app-server"];
  for (const feature of ["plugins", "apps", "hooks"]) args.push("--disable", feature);
  for (const name of mcpServers) args.push("-c", `mcp_servers.${name}={command="disabled",enabled=false}`);
  // Exact file names only: Codex takes many seconds to start when it must search for a pattern.
  const denied = secretFiles.map(file => `${JSON.stringify(file)}="deny"`).join(",");
  const files = denied ? `,filesystem={":workspace_roots"={${denied}}}` : "";
  args.push("-c", `default_permissions="${READ_PROFILE}"`);
  args.push("-c", `permissions={${READ_PROFILE}={extends=":read-only"${files}},${EDIT_PROFILE}={extends=":workspace"${files}}}`);
  return args;
}

export function findSecretFiles(root: string): string[] {
  try {
    return readdirSync(root).filter(name => /^\.env(\..+)?$/i.test(name) && !/\.(example|sample|template)$/i.test(name));
  } catch { return []; }
}

export function findMcpServers(root: string): string[] {
  const names = new Set<string>();
  for (const directory of [process.env.CODEX_HOME || join(homedir(), ".codex"), join(root, ".codex")]) {
    try {
      const config = readFileSync(join(directory, "config.toml"), "utf8");
      for (const match of config.matchAll(/^\s*\[mcp_servers\.("[^"]+"|[\w-]+)/gm)) names.add(match[1]);
    } catch { /* No config there. */ }
  }
  return [...names];
}
