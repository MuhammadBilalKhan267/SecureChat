// Replaced in each bundle after esbuild runs. A cached manifest alone cannot
// identify the code already injected into an open WhatsApp tab.
export const buildId: string = "__SECURECHAT_BUILD_ID__";

export function matchesBuild(other: unknown) {
  return (
    other === buildId && chrome.runtime.getManifest().version_name === buildId
  );
}

export const reloadNotice = "Reload the extension, then refresh this tab.";
