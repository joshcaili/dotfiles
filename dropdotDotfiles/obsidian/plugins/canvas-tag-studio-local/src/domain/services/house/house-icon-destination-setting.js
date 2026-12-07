const { resolveHouseFolderDestinationByName } = require("./house-folder-sync-service.js");

function validateHouseIconDestination(plugin, value) {
  const name = String(value == null ? "" : value).trim();
  const vault = plugin.app.vault;
  const root = vault.getAbstractFileByPath(plugin.housePath);
  if (!root || !Array.isArray(root.children)) return { ok: false, message: "Set House Path to an existing folder first." };
  const result = resolveHouseFolderDestinationByName({ vault, db: plugin.db, housePath: plugin.housePath, destinationName: name });
  if (result.ok) return { ...result, name, message: `Destination: ${result.destinationPath}` };
  const messages = {
    invalid_destination_name: "Enter a House folder name, not a path. Leave blank to use House Path.",
    ambiguous_destination_name: `More than one managed House folder is named "${name}". Choose a unique folder name.`,
    destination_name_not_found: `No managed House folder named "${name}" exists. Choose an existing House folder or leave blank to use House Path.`
  };
  return { ...result, message: messages[result.reason] || "Invalid House destination." };
}

async function saveHouseIconDestination(plugin, value) {
  const result = validateHouseIconDestination(plugin, value);
  if (!result.ok) return result;
  const previous = plugin.newHouseIconDestinationName;
  plugin.newHouseIconDestinationName = result.name;
  try { await plugin.saveSettings(); }
  catch (error) { plugin.newHouseIconDestinationName = previous; throw error; }
  return result;
}

module.exports = { validateHouseIconDestination, saveHouseIconDestination };
