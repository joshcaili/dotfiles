import React, { useState, useEffect, useRef, useCallback } from 'react';
const { savedAddTagCommandDisplayName } = require('../plugin/saved-add-tag-commands.js');
const { savedPreviewGalleryDisplayName } = require('../plugin/saved-preview-gallery-commands.js');
const { savedAddRelationCommandDisplayName } = require('../plugin/saved-add-relation-commands.js');
const {
  GROUP_LABEL_HOVER_AREA_DEFAULTS,
  GROUP_LABEL_HOVER_AREA_MIN,
  GROUP_LABEL_HOVER_AREA_MAX,
  normalizeGroupLabelHoverAreaDimension
} = require('../gallery/gallery-group-labels.js');

// Surface metadata is inlined here to avoid a CommonJS require inside TSX.
const GRAPH_ALL_SURFACES = [
  { id: 'hierarchy-superset', label: 'Hierarchy / Superset' },
  { id: 'all-tag-graph', label: 'All Tag Graph' },
  { id: 'house-widget', label: 'House' },
  { id: 'hierarchy-widget', label: 'Hierarchy Widget' }
];

export interface CanvasFilterSettingTabUIProps {
  plugin: any;
  app: any;
  onManageIgnoredTags: () => void;
  mountPathEditor: (container: HTMLElement, propertyName: string) => () => void;
  tagStudioFormatFamilyIdentityRules: (rules: any) => string;
  tagStudioParseFamilyIdentityRules: (rules: string) => any;
  tagStudioNormalizeGlobalTagAddEdgeReturnMode: (mode: string) => string;
}

const SettingItem = ({ name, description, children }: { name: string, description: string, children: React.ReactNode }) => (
  <div className="setting-item">
    <div className="setting-item-info">
      <div className="setting-item-name">{name}</div>
      <div className="setting-item-description">{description}</div>
    </div>
    <div className="setting-item-control">
      {children}
    </div>
  </div>
);

export function isOwnSettingsSectionToggle(control: HTMLElement, target: EventTarget | null) {
  const section = control.closest('.tagstudio-settings-section');
  return target === section?.querySelector(':scope > h3 > .tagstudio-settings-section-toggle');
}

function SettingsSection({ id, title, collapsedIds, onToggle, children }: {
  id: string;
  title: string;
  collapsedIds: string[];
  onToggle: (id: string) => void;
  children: React.ReactNode;
}) {
  const expanded = !collapsedIds.includes(id);
  const panelId = `tagstudio-settings-${id}`;
  return (
    <section className="tagstudio-settings-section">
      <h3>
        <button
          type="button"
          className="tagstudio-settings-section-toggle"
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={() => onToggle(id)}
        >
          <span className="tagstudio-settings-section-chevron" aria-hidden="true" />
          {title}
        </button>
      </h3>
      <div id={panelId} hidden={!expanded}>
        {children}
      </div>
    </section>
  );
}

// ─── Appearance snapshot defaults ────────────────────────────────────────────
const DEFAULT_APPEARANCE: AppearanceSnapshot = {
  nodeSize: 1,
  nodeTextSize: 1,
  arrowSize: 1,
  lineThickness: 1,
  levelSpacing: 1,
  nodeSpacing: 1,
  relationLabelSize: 1,
  defaultZoom: 1,
  nodeShape: 'circle'
};
const SHAPE_OPTIONS = [['circle', 'Circle'], ['rounded-rect', 'Rounded'], ['rect', 'Square']] as const;

// ─── Inline appearance editor (reused in every group Edit panel) ──────────────
interface AppearanceSnapshot {
  nodeSize?: number;
  nodeTextSize?: number;
  arrowSize?: number;
  lineThickness?: number;
  levelSpacing?: number;
  nodeSpacing?: number;
  relationLabelSize?: number;
  defaultZoom?: number;
  nodeShape?: string;
}

const CONTROL_CONFIGS: {
  key: keyof AppearanceSnapshot;
  label: string;
  min: number;
  max: number;
  step: number;
}[] = [
  { key: 'nodeSize', label: 'Node size', min: 0.5, max: 8.0, step: 0.1 },
  { key: 'nodeTextSize', label: 'Node text size', min: 0.2, max: 4.0, step: 0.05 },
  { key: 'arrowSize', label: 'Arrow size', min: 0.5, max: 4.0, step: 0.1 },
  { key: 'lineThickness', label: 'Edge thickness', min: 0.2, max: 4.0, step: 0.1 },
  { key: 'levelSpacing', label: 'Edge length / level distance', min: 0.1, max: 3.0, step: 0.05 },
  { key: 'nodeSpacing', label: 'Node spacing/distance', min: 0.05, max: 3.0, step: 0.05 },
  { key: 'relationLabelSize', label: 'Relationship label size', min: 0.2, max: 4.0, step: 0.05 },
  { key: 'defaultZoom', label: 'Default zoom', min: 0.2, max: 8.0, step: 0.05 }
];

const AppearanceEditor = ({
  value,
  onChange,
}: {
  value: AppearanceSnapshot;
  onChange: (next: AppearanceSnapshot) => void;
  plugin?: any;
}) => {
  const patch = (key: keyof AppearanceSnapshot, v: string | number) =>
    onChange({ ...value, [key]: v });
  const fmt = (n: number) => `${Math.round(n * 100)}%`;
  return (
    <div className="tagstudio-appearance-editor">
      {CONTROL_CONFIGS.map(({ key, label, min, max, step }) => {
        const curVal = (value[key] as number) ?? (DEFAULT_APPEARANCE[key] as number) ?? 1;
        return (
          <div key={key} className="tagstudio-graph-appearance-control">
            <div className="tagstudio-graph-appearance-control-heading">
              <label>{label}</label>
              <output>{fmt(curVal)}</output>
            </div>
            <input
              type="range"
              min={String(min)}
              max={String(max)}
              step={String(step)}
              value={curVal}
              onChange={(e) => patch(key, Number(e.target.value))}
            />
          </div>
        );
      })}
      <div className="tagstudio-graph-appearance-control">
        <label>Node shape</label>
        <div className="tagstudio-graph-shape-segmented" role="group" aria-label="Node shape">
          {SHAPE_OPTIONS.map(([v, label]) => (
            <button
              key={v}
              type="button"
              className={(value.nodeShape || 'circle') === v ? 'is-active' : ''}
              aria-pressed={String((value.nodeShape || 'circle') === v)}
              onClick={() => patch('nodeShape', v)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

// ─── Group row ────────────────────────────────────────────────────────────────
function generateGroupId() {
  return `grp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

const AppearanceGroupRow = ({
  groupId,
  group,
  assignedSurfaces,
  allSurfaces,
  allGroups,
  onRename,
  onDelete,
  onSettingsChange,
  onSurfaceReassign,
}: {
  groupId: string;
  group: { name: string; settings: AppearanceSnapshot };
  assignedSurfaces: { id: string; label: string }[];
  allSurfaces: { id: string; label: string }[];
  allGroups: [string, { name: string }][];
  onRename: (name: string) => void;
  onDelete: () => void;
  onSettingsChange: (settings: AppearanceSnapshot) => void;
  onSurfaceReassign: (surfaceId: string, newGroupId: string | null) => void;
}) => {
  const [editingName, setEditingName] = useState(false);
  const [nameInput, setNameInput] = useState(group.name || '');
  const [showSettings, setShowSettings] = useState(false);
  const isPrivate = groupId.startsWith('__ungrouped__');

  useEffect(() => {
    setNameInput(group.name || '');
  }, [group.name]);

  const commitName = () => {
    const trimmed = nameInput.trim();
    if (trimmed && trimmed !== group.name) onRename(trimmed);
    else setNameInput(group.name || '');
    setEditingName(false);
  };

  if (isPrivate) return null; // private per-surface buckets are not shown as real groups

  return (
    <div className="tagstudio-appearance-group-row">
      <div className="tagstudio-appearance-group-header">
        {editingName ? (
          <div className="tagstudio-appearance-group-name-edit-wrap">
            <input
              className="tagstudio-appearance-group-name-input"
              value={nameInput}
              autoFocus
              placeholder="Group name"
              onChange={(e) => setNameInput(e.target.value)}
              onBlur={(event) => {
                if (!isOwnSettingsSectionToggle(event.currentTarget, event.relatedTarget)) commitName();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitName();
                if (e.key === 'Escape') {
                  setNameInput(group.name || '');
                  setEditingName(false);
                }
              }}
            />
            <button type="button" className="mod-cta" onClick={commitName}>Save</button>
          </div>
        ) : (
          <div className="tagstudio-appearance-group-name-display">
            <span
              className="tagstudio-appearance-group-name"
              onClick={() => setEditingName(true)}
              title="Click to rename"
            >
              {group.name || 'Unnamed group'}
            </span>
            <button
              type="button"
              className="tagstudio-appearance-rename-btn"
              onClick={() => setEditingName(true)}
              title="Rename group"
            >
              Rename
            </button>
          </div>
        )}
        <div className="tagstudio-appearance-group-actions">
          <button type="button" onClick={() => setShowSettings((v) => !v)}>
            {showSettings ? 'Done' : 'Edit'}
          </button>
          <button type="button" className="mod-warning" onClick={onDelete} title="Delete group (surfaces become ungrouped)">
            Delete
          </button>
        </div>
      </div>

      {showSettings && (
        <div className="tagstudio-appearance-group-editor">
          <div className="tagstudio-graph-appearance-control tagstudio-group-name-editor-control">
            <div className="tagstudio-graph-appearance-control-heading">
              <label>Group name</label>
            </div>
            <input
              type="text"
              className="tagstudio-appearance-group-editor-name-input"
              value={nameInput}
              placeholder="Group name"
              onChange={(e) => setNameInput(e.target.value)}
              onBlur={() => {
                const trimmed = nameInput.trim();
                if (trimmed && trimmed !== group.name) onRename(trimmed);
                else setNameInput(group.name || '');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  const trimmed = nameInput.trim();
                  if (trimmed && trimmed !== group.name) onRename(trimmed);
                  (e.target as HTMLInputElement).blur();
                }
              }}
            />
          </div>
          <AppearanceEditor
            value={{ ...DEFAULT_APPEARANCE, ...(group.settings || {}) }}
            onChange={onSettingsChange}
          />
        </div>
      )}

      <div className="tagstudio-appearance-group-surfaces">
        {assignedSurfaces.length === 0 && (
          <span className="tagstudio-appearance-surface-empty">No surfaces assigned</span>
        )}
        {assignedSurfaces.map(({ id, label }) => (
          <div key={id} className="tagstudio-appearance-surface-chip">
            <span>{label}</span>
            <select
              className="dropdown tagstudio-appearance-surface-reassign"
              value={groupId}
              onChange={(e) => {
                const next = e.target.value === '__ungrouped__' ? null : e.target.value;
                onSurfaceReassign(id, next);
              }}
              aria-label={`Move ${label} to group`}
            >
              {allGroups.filter(([gid]) => !gid.startsWith('__ungrouped__')).map(([gid, g]) => (
                <option key={gid} value={gid}>{g.name || 'Unnamed'}</option>
              ))}
              <option value="__ungrouped__">Ungrouped (independent)</option>
            </select>
          </div>
        ))}
      </div>
    </div>
  );
};

// ─── Ungrouped surfaces row ───────────────────────────────────────────────────
const UngroupedSurfaces = ({
  surfaces,
  allGroups,
  onSurfaceReassign,
}: {
  surfaces: { id: string; label: string }[];
  allGroups: [string, { name: string }][];
  onSurfaceReassign: (surfaceId: string, newGroupId: string | null) => void;
}) => {
  if (surfaces.length === 0) return null;
  return (
    <div className="tagstudio-appearance-group-row tagstudio-appearance-ungrouped-row">
      <div className="tagstudio-appearance-group-header">
        <span className="tagstudio-appearance-group-name tagstudio-appearance-ungrouped-label">Ungrouped</span>
      </div>
      <div className="tagstudio-appearance-group-surfaces">
        {surfaces.map(({ id, label }) => (
          <div key={id} className="tagstudio-appearance-surface-chip">
            <span>{label}</span>
            <select
              className="dropdown tagstudio-appearance-surface-reassign"
              value="__ungrouped__"
              onChange={(e) => {
                const next = e.target.value === '__ungrouped__' ? null : e.target.value;
                onSurfaceReassign(id, next);
              }}
              aria-label={`Assign ${label} to group`}
            >
              <option value="__ungrouped__">Ungrouped (independent)</option>
              {allGroups.filter(([gid]) => !gid.startsWith('__ungrouped__')).map(([gid, g]) => (
                <option key={gid} value={gid}>{g.name || 'Unnamed'}</option>
              ))}
            </select>
          </div>
        ))}
      </div>
    </div>
  );
};

// ─── Group Manager section ────────────────────────────────────────────────────
const AppearanceGroupManager = ({ plugin, onSave }: { plugin: any; onSave: () => void }) => {
  // Local mirror of plugin.appearanceGroups and plugin.graphSurfaceGroups
  const [groups, setGroups] = useState<Record<string, { name: string; settings: AppearanceSnapshot }>>(
    () => ({ ...(plugin.appearanceGroups || {}) })
  );
  const [surfaceGroups, setSurfaceGroups] = useState<Record<string, string | null>>(
    () => ({ ...(plugin.graphSurfaceGroups || {}) })
  );

  const persist = useCallback(
    (nextGroups: typeof groups, nextSurfaceGroups: typeof surfaceGroups) => {
      plugin.appearanceGroups = nextGroups;
      plugin.graphSurfaceGroups = nextSurfaceGroups;
      void plugin.saveSettings().then(() => onSave());
    },
    [plugin, onSave]
  );

  const createGroup = () => {
    const id = generateGroupId();
    const next = { ...groups, [id]: { name: `Group ${Object.keys(groups).filter(k => !k.startsWith('__ungrouped__')).length + 1}`, settings: { ...DEFAULT_APPEARANCE } } };
    setGroups(next);
    persist(next, surfaceGroups);
  };

  const renameGroup = (groupId: string, name: string) => {
    const next = { ...groups, [groupId]: { ...groups[groupId], name } };
    setGroups(next);
    persist(next, surfaceGroups);
  };

  const deleteGroup = (groupId: string) => {
    const { [groupId]: _, ...rest } = groups;
    // Move surfaces from the deleted group to null (ungrouped)
    const nextSG = { ...surfaceGroups };
    for (const [sid, gid] of Object.entries(nextSG)) {
      if (gid === groupId) nextSG[sid] = null;
    }
    setGroups(rest);
    setSurfaceGroups(nextSG);
    persist(rest, nextSG);
  };

  const updateGroupSettings = (groupId: string, settings: AppearanceSnapshot) => {
    const next = { ...groups, [groupId]: { ...groups[groupId], settings } };
    setGroups(next);
    persist(next, surfaceGroups);
    // Broadcast so live renderers update immediately
    const surfacesInGroup = GRAPH_ALL_SURFACES.filter(({ id }) => surfaceGroups[id] === groupId);
    for (const { id } of surfacesInGroup) {
      window.dispatchEvent(new CustomEvent('tagstudio:graph-appearance-changed', {
        detail: { surfaceId: id, ...settings }
      }));
    }
  };

  const reassignSurface = (surfaceId: string, newGroupId: string | null) => {
    const next = { ...surfaceGroups, [surfaceId]: newGroupId };
    setSurfaceGroups(next);
    persist(groups, next);
  };

  const realGroupEntries = Object.entries(groups).filter(([id]) => !id.startsWith('__ungrouped__'));
  const ungroupedSurfaces = GRAPH_ALL_SURFACES.filter(({ id }) => {
    const gid = surfaceGroups[id];
    return !gid || gid.startsWith('__ungrouped__') || !groups[gid];
  });

  return (
    <div className="tagstudio-appearance-group-manager">
      <div className="tagstudio-appearance-groups-list">
        {realGroupEntries.length === 0 && (
          <div className="tagstudio-appearance-empty-state">
            No groups yet. Create one to give surfaces independent appearance settings.
          </div>
        )}
        {realGroupEntries.map(([groupId, group]) => {
          const assigned = GRAPH_ALL_SURFACES.filter(({ id }) => surfaceGroups[id] === groupId);
          return (
            <AppearanceGroupRow
              key={groupId}
              groupId={groupId}
              group={group as { name: string; settings: AppearanceSnapshot }}
              assignedSurfaces={assigned}
              allSurfaces={GRAPH_ALL_SURFACES}
              allGroups={realGroupEntries as [string, { name: string }][]}
              onRename={(name) => renameGroup(groupId, name)}
              onDelete={() => deleteGroup(groupId)}
              onSettingsChange={(s) => updateGroupSettings(groupId, s)}
              onSurfaceReassign={reassignSurface}
            />
          );
        })}
        <UngroupedSurfaces
          surfaces={ungroupedSurfaces}
          allGroups={realGroupEntries as [string, { name: string }][]}
          onSurfaceReassign={reassignSurface}
        />
      </div>
      <button type="button" className="mod-cta tagstudio-create-group-btn" onClick={createGroup}>
        + Create Appearance Group
      </button>
    </div>
  );
};

export const CanvasFilterSettingTabUI: React.FC<CanvasFilterSettingTabUIProps> = ({
  plugin,
  app,
  onManageIgnoredTags,
  mountPathEditor,
  tagStudioFormatFamilyIdentityRules,
  tagStudioParseFamilyIdentityRules,
  tagStudioNormalizeGlobalTagAddEdgeReturnMode
}) => {
  // Use local state to force re-renders when settings change
  const [, setTick] = useState(0);
  const forceUpdate = () => setTick(t => t + 1);
  const sectionState = {
    collapsedIds: plugin.collapsedSettingsSectionIds ?? [],
    onToggle: (id: string) => {
      const ids: string[] = plugin.collapsedSettingsSectionIds ?? [];
      plugin.collapsedSettingsSectionIds = ids.includes(id)
        ? ids.filter(collapsedId => collapsedId !== id)
        : [...ids, id];
      forceUpdate();
      void plugin.saveSettings().catch((error: unknown) => {
        console.error('Canvas Tag Studio could not save settings section folds', error);
      });
    }
  };
  const savedAddTagCommands = Array.isArray(plugin.savedAddTagCommands) ? plugin.savedAddTagCommands : [];
  const savedAddRelationCommands = Array.isArray(plugin.savedAddRelationCommands) ? plugin.savedAddRelationCommands : [];

  const cmRef = useRef<HTMLDivElement>(null);
  const houseCmRef = useRef<HTMLDivElement>(null);
  const iconsCmRef = useRef<HTMLDivElement>(null);
  const newIconDestinationCmRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const disposers = [
      cmRef.current && mountPathEditor(cmRef.current, 'galleryPath'),
      houseCmRef.current && mountPathEditor(houseCmRef.current, 'housePath'),
      iconsCmRef.current && mountPathEditor(iconsCmRef.current, 'iconsPath'),
      newIconDestinationCmRef.current && mountPathEditor(newIconDestinationCmRef.current, 'newHouseIconDestinationName')
    ];
    return () => disposers.forEach(dispose => { if (dispose) dispose(); });
  }, [mountPathEditor]);

  return (
    <>
      <h1 className="tagstudio-settings-title">Canvas Tag Studio</h1>

      <SettingsSection id="search-navigation" title="Search & Navigation" {...sectionState}>
        <SettingItem
          name="Search focus hotkey"
          description="Single key to open tag jump search in the Tag Graph, or focus the search bar. Obsidian's native hotkeys usually require modifiers, but this setting allows a single key."
        >
          <input
            type="text"
            placeholder="/"
            value={plugin.searchHotKey || ''}
            onChange={async (e) => {
              plugin.searchHotKey = e.target.value.trim();
              await plugin.saveSettings();
              forceUpdate();
            }}
          />
        </SettingItem>

        <SettingItem
          name="Gallery Path"
          description="Vault-relative folder for standalone media and file cards (e.g. 'Media/'). Subfolders are included. Canvas group and text nodes are shown from every vault canvas."
        >
          <div
            ref={cmRef}
            className="tagstudio-cm-wrapper"
            style={{ width: '250px', border: '1px solid var(--background-modifier-border-focus)', borderRadius: '4px', padding: '2px' }}
          />
        </SettingItem>

        <SettingItem
          name="New icon folder destination"
          description="Name of the managed House folder where matching folders for future images are created, such as Inbox. Leave blank to use House Path. Only an existing, uniquely named managed House folder is accepted. Changes are checked when you leave this field; invalid names are not saved. Moving that folder does not require a settings update."
        >
          <div
            ref={newIconDestinationCmRef}
            className="tagstudio-cm-wrapper"
            style={{ width: '250px', border: '1px solid var(--background-modifier-border-focus)', borderRadius: '4px', padding: '2px' }}
          />
        </SettingItem>

        <SettingItem
          name="House Path"
          description="Vault-relative authoritative folder hierarchy for House Entries."
        >
          <div
            ref={houseCmRef}
            className="tagstudio-cm-wrapper"
            style={{ width: '250px', border: '1px solid var(--background-modifier-border-focus)', borderRadius: '4px', padding: '2px' }}
          />
        </SettingItem>

        <SettingItem
          name="House Icons Path"
          description="Vault-relative mirrored avatar hierarchy shown as House gallery cards."
        >
          <div
            ref={iconsCmRef}
            className="tagstudio-cm-wrapper"
            style={{ width: '250px', border: '1px solid var(--background-modifier-border-focus)', borderRadius: '4px', padding: '2px' }}
          />
        </SettingItem>

        <SettingItem
          name="Show canvas image and video nodes"
          description="Show image/video file nodes from any canvas as gallery cards, independent of Gallery Path. They use Media Zoom. Canvas links and other canvas file types remain hidden."
        >
          <div
            className={`checkbox-container ${plugin.showCanvasMediaFileNodes !== false ? 'is-enabled' : ''}`}
            onClick={async () => {
              plugin.showCanvasMediaFileNodes = plugin.showCanvasMediaFileNodes === false ? true : false;
              await plugin.saveSettings();
              plugin.scheduleGalleryRefresh();
              forceUpdate();
            }}
          >
            <input type="checkbox" checked={plugin.showCanvasMediaFileNodes !== false} readOnly />
          </div>
        </SettingItem>

        <SettingItem
          name="Gallery sidebar auto-open"
          description="Manual only adds the Canvas sidebar tab in the background once per workspace session. Click the sidebar tab to show it."
        >
          <select
            className="dropdown"
            value={plugin.gallerySidebarBehavior || 'onSelect'}
            onChange={async (e) => {
              plugin.gallerySidebarBehavior = e.target.value;
              await plugin.saveSettings();
              void plugin.registerManualSidebarTab();
              forceUpdate();
            }}
          >
            <option value="never">Manual only</option>
            <option value="onSelect">When a card is clicked</option>
            <option value="always">When opening the gallery</option>
          </select>
        </SettingItem>

        <SettingItem
          name="Canvas sidebar auto-open"
          description="Manual only adds the Canvas sidebar tab in the background once per workspace session. The last option shows it once for each newly opened canvas tab."
        >
          <select
            className="dropdown"
            value={plugin.canvasSidebarBehavior || 'onSelect'}
            onChange={async (e) => {
              plugin.canvasSidebarBehavior = e.target.value;
              await plugin.saveSettings();
              void plugin.registerManualSidebarTab();
              forceUpdate();
            }}
          >
            <option value="never">Manual only</option>
            <option value="onSelect">On canvas node selection</option>
            <option value="always">Once when opening a canvas tab</option>
          </select>
        </SettingItem>

        <SettingItem
          name="Gallery multi-select modifier"
          description="Hold this key while clicking a gallery card to toggle its selection. Hold Shift and drag to toggle every card touched by a selection rectangle."
        >
          <select
            className="dropdown"
            value={plugin.galleryMultiSelectModifier === "alt" ? "alt" : "primary"}
            onChange={async (e) => {
              plugin.galleryMultiSelectModifier = e.target.value === "alt" ? "alt" : "primary";
              await plugin.saveSettings();
              forceUpdate();
            }}
          >
            <option value="primary">Command (macOS) / Control (Windows/Linux)</option>
            <option value="alt">Option (macOS) / Alt (Windows/Linux)</option>
          </select>
        </SettingItem>

        <SettingItem
          name="Group-label hover box"
          description="Size of the rectangle centered on your pointer. Labels are visible by default; every overlapping group label is hidden. Also available in the gallery gear menu."
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <label>
              Width
              <input
                type="number"
                min={GROUP_LABEL_HOVER_AREA_MIN}
                max={GROUP_LABEL_HOVER_AREA_MAX}
                style={{ width: '64px', marginLeft: '4px' }}
                value={normalizeGroupLabelHoverAreaDimension(
                  plugin.groupLabelHoverAreaWidth,
                  GROUP_LABEL_HOVER_AREA_DEFAULTS.width
                )}
                onChange={async (e) => {
                  plugin.groupLabelHoverAreaWidth = normalizeGroupLabelHoverAreaDimension(
                    e.target.value,
                    GROUP_LABEL_HOVER_AREA_DEFAULTS.width
                  );
                  await plugin.saveSettings();
                  plugin.scheduleGalleryRefresh();
                  forceUpdate();
                }}
              />
            </label>
            <label>
              Height
              <input
                type="number"
                min={GROUP_LABEL_HOVER_AREA_MIN}
                max={GROUP_LABEL_HOVER_AREA_MAX}
                style={{ width: '64px', marginLeft: '4px' }}
                value={normalizeGroupLabelHoverAreaDimension(
                  plugin.groupLabelHoverAreaHeight,
                  GROUP_LABEL_HOVER_AREA_DEFAULTS.height
                )}
                onChange={async (e) => {
                  plugin.groupLabelHoverAreaHeight = normalizeGroupLabelHoverAreaDimension(
                    e.target.value,
                    GROUP_LABEL_HOVER_AREA_DEFAULTS.height
                  );
                  await plugin.saveSettings();
                  plugin.scheduleGalleryRefresh();
                  forceUpdate();
                }}
              />
            </label>
            <span aria-hidden="true">px</span>
          </div>
        </SettingItem>
      </SettingsSection>

      <SettingsSection id="gallery-zoom-ranges" title="Gallery Zoom Ranges" {...sectionState}>
        <SettingItem
          name="Media Zoom range"
          description="Min (1 tick over from 0) and Max zoom for canvas image/video cards and standalone media cards."
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span>Min:</span>
            <input
              type="number"
              min="1"
              max={plugin.mediaZoomMax !== undefined ? plugin.mediaZoomMax : 8}
              style={{ width: '60px' }}
              value={plugin.mediaZoomMin !== undefined ? plugin.mediaZoomMin : 1}
              onChange={async (e) => {
                const val = Math.max(1, parseInt(e.target.value, 10) || 1);
                plugin.mediaZoomMin = val;
                if ((plugin.mediaZoomMax !== undefined ? plugin.mediaZoomMax : 8) < val) {
                  plugin.mediaZoomMax = val;
                }
                await plugin.saveSettings();
                forceUpdate();
              }}
            />
            <span>Max:</span>
            <input
              type="number"
              min={plugin.mediaZoomMin !== undefined ? plugin.mediaZoomMin : 1}
              style={{ width: '60px' }}
              value={plugin.mediaZoomMax !== undefined ? plugin.mediaZoomMax : 8}
              onChange={async (e) => {
                const minVal = plugin.mediaZoomMin !== undefined ? plugin.mediaZoomMin : 1;
                const val = Math.max(minVal, parseInt(e.target.value, 10) || minVal);
                plugin.mediaZoomMax = val;
                await plugin.saveSettings();
                forceUpdate();
              }}
            />
          </div>
        </SettingItem>

        <SettingItem
          name="Text Zoom range"
          description="Min (1 tick over from 0) and Max zoom for canvas text cards."
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span>Min:</span>
            <input
              type="number"
              min="1"
              max={plugin.textZoomMax !== undefined ? plugin.textZoomMax : 25}
              style={{ width: '60px' }}
              value={plugin.textZoomMin !== undefined ? plugin.textZoomMin : 1}
              onChange={async (e) => {
                const val = Math.max(1, parseInt(e.target.value, 10) || 1);
                plugin.textZoomMin = val;
                if ((plugin.textZoomMax !== undefined ? plugin.textZoomMax : 25) < val) {
                  plugin.textZoomMax = val;
                }
                await plugin.saveSettings();
                forceUpdate();
              }}
            />
            <span>Max:</span>
            <input
              type="number"
              min={plugin.textZoomMin !== undefined ? plugin.textZoomMin : 1}
              style={{ width: '60px' }}
              value={plugin.textZoomMax !== undefined ? plugin.textZoomMax : 25}
              onChange={async (e) => {
                const minVal = plugin.textZoomMin !== undefined ? plugin.textZoomMin : 1;
                const val = Math.max(minVal, parseInt(e.target.value, 10) || minVal);
                plugin.textZoomMax = val;
                await plugin.saveSettings();
                forceUpdate();
              }}
            />
          </div>
        </SettingItem>

        <SettingItem
          name="Group Zoom range"
          description="Min (1 tick over from 0) and Max zoom for canvas group cards."
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span>Min:</span>
            <input
              type="number"
              min="1"
              max={plugin.groupZoomMax !== undefined ? plugin.groupZoomMax : 8}
              style={{ width: '60px' }}
              value={plugin.groupZoomMin !== undefined ? plugin.groupZoomMin : 1}
              onChange={async (e) => {
                const val = Math.max(1, parseInt(e.target.value, 10) || 1);
                plugin.groupZoomMin = val;
                if ((plugin.groupZoomMax !== undefined ? plugin.groupZoomMax : 8) < val) {
                  plugin.groupZoomMax = val;
                }
                await plugin.saveSettings();
                forceUpdate();
              }}
            />
            <span>Max:</span>
            <input
              type="number"
              min={plugin.groupZoomMin !== undefined ? plugin.groupZoomMin : 1}
              style={{ width: '60px' }}
              value={plugin.groupZoomMax !== undefined ? plugin.groupZoomMax : 8}
              onChange={async (e) => {
                const minVal = plugin.groupZoomMin !== undefined ? plugin.groupZoomMin : 1;
                const val = Math.max(minVal, parseInt(e.target.value, 10) || minVal);
                plugin.groupZoomMax = val;
                await plugin.saveSettings();
                forceUpdate();
              }}
            />
          </div>
        </SettingItem>

        <SettingItem
          name="File Zoom range"
          description="Min (1 tick over from 0) and Max zoom for canvas file nodes and non-media standalone files."
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span>Min:</span>
            <input
              type="number"
              min="1"
              max={plugin.fileZoomMax !== undefined ? plugin.fileZoomMax : 8}
              style={{ width: '60px' }}
              value={plugin.fileZoomMin !== undefined ? plugin.fileZoomMin : 1}
              onChange={async (e) => {
                const val = Math.max(1, parseInt(e.target.value, 10) || 1);
                plugin.fileZoomMin = val;
                if ((plugin.fileZoomMax !== undefined ? plugin.fileZoomMax : 8) < val) {
                  plugin.fileZoomMax = val;
                }
                await plugin.saveSettings();
                forceUpdate();
              }}
            />
            <span>Max:</span>
            <input
              type="number"
              min={plugin.fileZoomMin !== undefined ? plugin.fileZoomMin : 1}
              style={{ width: '60px' }}
              value={plugin.fileZoomMax !== undefined ? plugin.fileZoomMax : 8}
              onChange={async (e) => {
                const minVal = plugin.fileZoomMin !== undefined ? plugin.fileZoomMin : 1;
                const val = Math.max(minVal, parseInt(e.target.value, 10) || minVal);
                plugin.fileZoomMax = val;
                await plugin.saveSettings();
                forceUpdate();
              }}
            />
          </div>
        </SettingItem>
      </SettingsSection>

      <SettingsSection id="data-management" title="Data Management" {...sectionState}>
        <SettingItem
          name="Manage ignored tags"
          description="Tags that are hidden from the gallery and graph views."
        >
          <button onClick={onManageIgnoredTags}>Edit ignored tags</button>
        </SettingItem>
      </SettingsSection>

      <SettingsSection id="saved-add-tag-commands" title="Saved Add-Tag Commands" {...sectionState}>
        <SettingItem
          name="Create command"
          description="Create a reusable command that applies a chosen Global Add tag, preset policy, and entry edge to the current selection."
        >
          <button className="mod-cta" onClick={() => plugin.beginSavedAddTagCommandFactory(null, forceUpdate)}>Create command</button>
        </SettingItem>

        {savedAddTagCommands.length === 0 ? (
          <div className="setting-item-description">No saved Add-Tag commands yet.</div>
        ) : savedAddTagCommands.map((command: any) => {
          const policy = command.forceNewInstance
            ? command.presetName ? `New instance · preset: ${command.presetName}` : "New tag instance"
            : command.presetName ? `Merge/preset: ${command.presetName}` : "Merge existing tag";
          const edge = command.edgeLabel ? command.edgeLabel : "()";
          return (
            <SettingItem
              key={command.id}
              name={savedAddTagCommandDisplayName(command)}
              description={`Tag: ${command.tagName} · ${policy} · edge: ${edge}`}
            >
              <button onClick={() => plugin.promptRenameSavedAddTagCommand(command.id, forceUpdate)}>Rename</button>
              <button onClick={() => plugin.beginSavedAddTagCommandFactory(command.id, forceUpdate)}>Reconfigure</button>
              <button className="mod-warning" onClick={async () => {
                if (!window.confirm(`Delete saved command \"${command.name}\"?`)) return;
                await plugin.deleteSavedAddTagCommand(command.id);
                forceUpdate();
              }}>Delete</button>
            </SettingItem>
          );
        })}
      </SettingsSection>

      <SettingsSection id="saved-add-relation-commands" title="Saved Add-Relation Commands" {...sectionState}>
        <SettingItem
          name="Create command"
          description="Choose a fixed relation. Running the saved command changes the selected edge to that relation, or opens Global Add's tag chooser for selected cards or nodes."
        >
          <button className="mod-cta" onClick={() => plugin.beginSavedAddRelationCommandFactory(null, forceUpdate)}>Create command</button>
        </SettingItem>

        {savedAddRelationCommands.length === 0 ? (
          <div className="setting-item-description">No saved Add-Relation commands yet.</div>
        ) : savedAddRelationCommands.map((command: any) => (
          <SettingItem key={command.id} name={savedAddRelationCommandDisplayName(command)}
            description={`Relation: ${command.edgeLabel || "()"} · Change the selected edge, or choose a tag for selected cards/nodes`}>
            <button onClick={() => plugin.promptRenameSavedAddRelationCommand(command.id, forceUpdate)}>Rename</button>
            <button onClick={() => plugin.beginSavedAddRelationCommandFactory(command.id, forceUpdate)}>Reconfigure</button>
            <button className="mod-warning" onClick={async () => {
              if (!window.confirm(`Delete saved command "${command.name}"?`)) return;
              await plugin.deleteSavedAddRelationCommand(command.id);
              forceUpdate();
            }}>Delete</button>
          </SettingItem>
        ))}
      </SettingsSection>

      <SettingsSection id="saved-preview-gallery-commands" title="Saved Preview Gallery Commands" {...sectionState}>
        <SettingItem name="Create command" description="Name a gallery that remembers its own search and result settings. Changes save automatically while it is open.">
          <button className="mod-cta" onClick={() => plugin.promptSavedPreviewGalleryCommand(null, forceUpdate)}>Create command</button>
        </SettingItem>
        {!(plugin.savedPreviewGalleries || []).length ? (
          <div className="setting-item-description">No saved preview gallery commands yet.</div>
        ) : plugin.savedPreviewGalleries.map((command: any) => (
          <SettingItem key={command.id} name={savedPreviewGalleryDisplayName(command)}>
            <button onClick={() => plugin.promptSavedPreviewGalleryCommand(command.id, forceUpdate)}>Rename</button>
            <button className="mod-warning" onClick={async () => {
              if (!window.confirm(`Delete saved command "${command.name}"?`)) return;
              await plugin.deleteSavedPreviewGalleryCommand(command.id);
              forceUpdate();
            }}>Delete</button>
          </SettingItem>
        ))}
      </SettingsSection>

      <SettingsSection id="graph-appearance" title="Graph Appearance" {...sectionState}>
        <div className="setting-item">
          <div className="setting-item-info">
            <div className="setting-item-name">Appearance Groups</div>
            <div className="setting-item-description">
              Group graph surfaces together so they share one appearance. Surfaces in different groups can be styled independently.
            </div>
          </div>
        </div>
        <AppearanceGroupManager plugin={plugin} onSave={forceUpdate} />
      </SettingsSection>

      <div className="tagstudio-settings-about">
        <p>Canvas Tag Studio v1.0.0</p>
      </div>
    </>
  );
};
