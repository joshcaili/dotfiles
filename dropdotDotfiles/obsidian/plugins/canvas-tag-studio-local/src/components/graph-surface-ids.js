/**
 * Canonical surface IDs for every distinct graph rendering context in Tag Studio.
 *
 * A new surface ID should only be added here when a genuine new renderer/view
 * is introduced in the code — not speculatively for surfaces that don't exist yet.
 */
const GRAPH_SURFACE_HIERARCHY_SUPERSET = "hierarchy-superset";
const GRAPH_SURFACE_ALL_TAG = "all-tag-graph";
const GRAPH_SURFACE_HOUSE_WIDGET = "house-widget";
const GRAPH_SURFACE_HIERARCHY_WIDGET = "hierarchy-widget";

/** Ordered list of all current surfaces (used for Group Manager UI). */
const GRAPH_ALL_SURFACES = [
  { id: GRAPH_SURFACE_HIERARCHY_SUPERSET, label: "Hierarchy / Superset" },
  { id: GRAPH_SURFACE_ALL_TAG, label: "All Tag Graph" },
  { id: GRAPH_SURFACE_HOUSE_WIDGET, label: "House" },
  { id: GRAPH_SURFACE_HIERARCHY_WIDGET, label: "Hierarchy Widget" }
];

module.exports = {
  GRAPH_SURFACE_HIERARCHY_SUPERSET,
  GRAPH_SURFACE_ALL_TAG,
  GRAPH_SURFACE_HOUSE_WIDGET,
  GRAPH_SURFACE_HIERARCHY_WIDGET,
  GRAPH_ALL_SURFACES
};
