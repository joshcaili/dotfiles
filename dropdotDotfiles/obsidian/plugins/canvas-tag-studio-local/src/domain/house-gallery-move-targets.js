function resolveHouseGalleryMoveTargets(options = {}) {
  const selected = Array.isArray(options.selectedTargets) ? options.selectedTargets : [];
  const isHouseTarget = typeof options.isHouseTarget === "function" ? options.isHouseTarget : () => false;
  const houseTargets = selected.filter((target) => target && isHouseTarget(target));
  if (houseTargets.length) {
    return { targets: houseTargets, ignoredCount: selected.length - houseTargets.length, usedFocusedCard: false };
  }
  const focusedTarget = options.focusedTarget;
  if (focusedTarget && isHouseTarget(focusedTarget)) {
    return { targets: [focusedTarget], ignoredCount: selected.length, usedFocusedCard: true };
  }
  return { targets: [], ignoredCount: selected.length, usedFocusedCard: false };
}

module.exports = { resolveHouseGalleryMoveTargets };
