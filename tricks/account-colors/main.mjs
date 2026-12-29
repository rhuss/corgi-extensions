// account-colors: color each agent's sidebar marker by its account.
//
// An account whose folder is an aprofile profile takes that profile's color
// (set with `aprofile edit <profile> --color`), read from aprofile's registry.
// Every other account gets a color from the "accounts" palette, which Settings
// -> Tricks and `corgi tricks palette` can change.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const REGISTRY = join(
  process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"),
  "aprofile",
  "registry.json",
);

// aprofile accepts #rrggbb or an ANSI color name. Markers take #rrggbb or one
// of Corgi's theme hues, so ANSI names map onto the nearest hue.
const HUES = {
  red: "red",
  green: "green",
  yellow: "yellow",
  blue: "blue",
  magenta: "purple",
  cyan: "teal",
};

export function markerColor(value) {
  if (typeof value !== "string") return null;
  if (/^#[0-9a-fA-F]{6}$/.test(value)) return value;
  const hue = HUES[value.toLowerCase().replace(/^bright/, "")];
  return hue ? { hue } : null;
}

function real(dir) {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

// The registry is re-read only when it changed, so a color edited in aprofile
// shows after the next `aprofile sync` without reloading the trick.
let cache = { registry: null, mtime: null, colors: new Map() };
export function profileColors(registry = REGISTRY) {
  let mtime;
  try {
    mtime = statSync(registry).mtimeMs;
  } catch {
    return new Map();
  }
  if (registry !== cache.registry || mtime !== cache.mtime) {
    const colors = new Map();
    try {
      for (const profile of JSON.parse(readFileSync(registry, "utf8")).profiles ?? []) {
        const color = markerColor(profile.color);
        if (color && profile.config_dir) colors.set(real(profile.config_dir), color);
      }
    } catch {
      // An unreadable registry leaves every account to the palette.
    }
    cache = { registry, mtime, colors };
  }
  return cache.colors;
}

// Pi's account folder is <profile>/agent, so the folder above counts as well.
function profileColor(directory) {
  const colors = profileColors(),
    dir = real(directory);
  return colors.get(dir) ?? colors.get(dirname(dir));
}

export function register(on, corgi) {
  const accountColor = corgi.palette.map("accounts");
  on("ui:agent.sidebar", async ({ agent, ui }) => {
    const account = agent.account;
    if (!account) return;
    const own = account.directory ? profileColor(account.directory) : undefined;
    ui.marker(own ?? (await accountColor(account.id)));
  });
}
