/**
 * Host-only OMP modules loaded at runtime. The plugin ships no copy;
 * the build marks `@oh-my-pi/*` external and the host remaps the imports.
 */
declare module "@oh-my-pi/pi-coding-agent/judgment" {
  export const hasNativeJudge: unknown;
  export const resolveJudge: unknown;
}

declare module "@oh-my-pi/pi-coding-agent/config/settings" {
  export const Settings: unknown;
}

declare module "@oh-my-pi/pi-coding-agent/extensibility/plugins" {
  export class PluginManager {
    setPluginSetting(pluginName: string, key: string, value: unknown): Promise<void>;
  }
}

declare module "@oh-my-pi/pi-utils/dirs" {
  export function getPluginsLockfile(): string;
}
