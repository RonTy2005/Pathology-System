const fs = require("fs/promises");
const os = require("os");
const path = require("path");

// Use installed capacity rather than free RAM so the default doesn't change
// based on which other applications happen to be open at launch.
function defaultLightweightMode(legacyWindows, bytes, processors) {
  return legacyWindows || (bytes > 0 && bytes <= 4 * 1024 ** 3) || (processors > 0 && processors <= 2);
}

async function createLightweightMode(userDataPath, legacyWindows, onChange) {
  const file = path.join(userDataPath, "lightweight-mode.json");
  let enabled;
  try {
    enabled = JSON.parse(await fs.readFile(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("Unable to read the local display preference.", error.message);
  }
  if (typeof enabled !== "boolean") {
    enabled = defaultLightweightMode(legacyWindows, os.totalmem(), os.availableParallelism?.() ?? os.cpus().length);
  }
  let saving = Promise.resolve();
  return {
    apply: () => onChange(enabled),
    menuItem: {
      label: "Lightweight mode",
      type: "checkbox",
      checked: enabled,
      click(item) {
        enabled = item.checked;
        onChange(enabled);
        const value = JSON.stringify(enabled);
        saving = saving.then(() => fs.writeFile(file, value, "utf8"))
          .catch(error => console.warn("Unable to save the local display preference.", error.message));
        return saving;
      },
    },
  };
}

module.exports = { createLightweightMode, defaultLightweightMode };
