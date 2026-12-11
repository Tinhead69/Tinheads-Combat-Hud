/**
 * Combat access to items held in actor containers.
 * Inventory transfers remain on the character / party sheets.
 */

import {
  canAttemptUse,
  getActivities,
  getActivationType,
  getDefaultIcon,
  itemArtwork,
  optionRequiresTarget,
  sheetItemTooltip,
  t
} from "./actor-options.mjs";
import { canResolveLocally } from "./permissions.mjs";
import { useItemGroupId } from "./use-items.mjs";

/**
 * Personal containers plus containers exposed to this actor by the optional
 * Shared Container module. Shared entries are visible to recipients, but only
 * users who own the container's source actor can activate its contents.
 * @param {Actor} actor
 * @returns {Array<object>}
 */
export function getContainerOptions(actor) {
  const options = [];
  if (!actor) return options;

  const sharedModuleActive = !!game.modules?.get?.("shared-container")?.active;
  const sources = new Map([[actor.uuid, { actor, shared: false }]]);

  // Shared Container is optional. When enabled, mirror its shared-owner
  // selection without requiring its internals or API to be present globally.
  if (sharedModuleActive) {
    const candidates = new Map();
    for (const item of game.items ?? []) candidates.set(item.uuid, item);
    for (const sourceActor of game.actors ?? []) {
      for (const item of sourceActor.items ?? []) candidates.set(item.uuid, item);
    }

    for (const item of candidates.values()) {
      if (item.pack || !item.visible || !isContainer(item) || !isSharedContainer(item)) continue;
      const sourceActor = item.parent?.documentName === "Actor"
        ? item.parent
        : Array.from(game.actors ?? []).find(candidate => candidate.items?.get?.(item.id) === item);
      if (!sourceActor) continue;

      const ownerIds = getSharedOwnerIds(item);
      const isSourceActor = sourceActor.id === actor.id;
      if (!isSourceActor && !ownerIds.includes(actor.id)) continue;
      if (containedBy(item)) continue;

      sources.set(`${sourceActor.uuid}:${item.id}`, {
        actor: sourceActor,
        item,
        shared: !isSourceActor,
        sharedContainer: true
      });
    }
  }

  for (const source of sources.values()) {
    const sourceItems = source.item ? [source.item] : Array.from(source.actor.items ?? []);
    for (const item of sourceItems) {
      // Shared containers are listed through the module-aware path above, so
      // they don't get duplicated in the character's personal container list.
      if (!source.item && sharedModuleActive && isSharedContainer(item)) continue;
      if (!isContainer(item) || containedBy(item)) continue;

      const shared = !!source.shared;
      const name = shared
        ? t("Containers.SharedName", { name: item.name, party: source.actor.name })
        : item.name;
      options.push({
        id: `container:${source.actor.uuid}:${item.id}`,
        kind: "container",
        name,
        img: itemArtwork(item) || getDefaultIcon("container"),
        item,
        containerId: item.id,
        sourceActor: source.actor,
        sourceActorUuid: source.actor.uuid,
        containerDepth: 1,
        shared,
        sharedContainer: !!source.sharedContainer,
        canUse: canResolveLocally(source.actor),
        available: true,
        tooltip: {
          title: name,
          description: shared ? t("Containers.SharedHint") : t("Containers.PersonalHint")
        }
      });
    }
  }
  return options.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Immediate contents of a container. Nested containers become another
 * container-selection wedge; usable embedded items use their native activity.
 * @param {object} containerOption
 * @returns {Array<object>}
 */
export function getContainerContentsOptions(containerOption) {
  const container = containerOption?.item;
  const actor = containerOption?.sourceActor;
  if (!container || !actor) return [];

  const items = Array.from(actor.items ?? [])
    .filter(item => containedBy(item) === container.id)
    .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || String(a.name).localeCompare(String(b.name)));

  const entries = items.map(item => {
    if (isContainer(item)) {
      const name = item.name;
      return {
        id: `container:${actor.uuid}:${item.id}`,
        kind: "container",
        name,
        img: itemArtwork(item) || getDefaultIcon("container"),
        item,
        containerId: item.id,
        sourceActor: actor,
        sourceActorUuid: actor.uuid,
        containerDepth: (containerOption.containerDepth ?? 1) + 1,
        shared: !!containerOption.shared,
        sharedContainer: !!containerOption.sharedContainer,
        canUse: !!containerOption.canUse,
        available: true,
        tooltip: {
          title: name,
          description: t("Containers.NestedHint")
        }
      };
    }

    const activity = getUseActivity(item);
    const uses = Number(item.system?.quantity ?? 1);
    const depleted = Number.isFinite(uses) && uses <= 0;
    // A recipient's access to a shared container is for viewing only. The
    // owner's own HUD lists the same source as a personal container and may use it.
    const canUse = !containerOption.shared && !!containerOption.canUse;
    const attempt = canUse && !depleted
      ? canAttemptUse(activity, item)
      : { ok: false, reason: !canUse ? t("Containers.ReadOnly") : t("Empty.NoItemUses") };
    const isCombatUsable = item.type === "consumable" || !!activity;
    const available = isCombatUsable && attempt.ok;
    const tooltip = sheetItemTooltip(item, {
      activity,
      targets: Number.isFinite(uses) && uses >= 0 ? `�${uses}` : null,
      note: containerOption.shared && !canUse ? t("Containers.ReadOnly") : "",
      reason: available ? "" : (attempt.reason || t("Containers.NotUsableInCombat"))
    });

    return {
      id: `container-item:${actor.uuid}:${item.id}`,
      kind: "container-item",
      name: item.name,
      img: itemArtwork(item, activity) || getDefaultIcon(item.type),
      item,
      activity,
      actor,
      sourceActorUuid: actor.uuid,
      shared: !!containerOption.shared,
      available,
      reason: available ? null : (attempt.reason || t("Containers.NotUsableInCombat")),
      requiresTarget: optionRequiresTarget(activity, item),
      tooltip
    };
  });

  // The HUD has only one outward ring left once a shared container is nested;
  // adding both categories and their contents there would overlap the wedges.
  return containerOption.sharedContainer && containerOption.containerDepth === 1
    ? groupSharedContents(entries)
    : entries;
}

function groupSharedContents(entries) {
  const groups = new Map();
  const ungrouped = [];
  for (const entry of entries) {
    const key = getContainerGroupId(entry);
    if (!key) {
      ungrouped.push(entry);
      continue;
    }
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }

  const labels = {
    potions: t("Containers.Groups.Potions"),
    scrolls: t("Containers.Groups.Scrolls"),
    consumables: t("Containers.Groups.Consumables"),
    equipment: t("Containers.Groups.Equipment"),
    weapons: t("Containers.Groups.Weapons"),
    tools: t("Containers.Groups.Tools"),
    lootArt: t("Containers.Groups.LootArt"),
    lootGear: t("Containers.Groups.LootGear"),
    lootGems: t("Containers.Groups.LootGems"),
    lootJunk: t("Containers.Groups.LootJunk"),
    lootMaterials: t("Containers.Groups.LootMaterials"),
    lootResources: t("Containers.Groups.LootResources"),
    lootTrade: t("Containers.Groups.LootTrade"),
    lootTreasure: t("Containers.Groups.LootTreasure"),
    containers: t("Containers.Groups.Containers"),
    other: t("Containers.Groups.Other")
  };
  const result = [];
  for (const [key, children] of groups) {
    if (children.length < 2 && !key.startsWith("loot")) {
      ungrouped.push(...children);
      continue;
    }
    const name = labels[key] ?? key;
    result.push({
      id: `container-category:${key}`,
      kind: "container-category",
      categoryKey: key,
      name,
      img: children[0].img,
      items: children,
      available: children.some(child => child.available !== false),
      tooltip: { title: name, description: t("Containers.CategoryHint", { name }) }
    });
  }
  return [...result, ...ungrouped].sort((a, b) => a.name.localeCompare(b.name));
}

function getContainerGroupId(entry) {
  if (entry.kind === "container") return "containers";
  const item = entry.item;
  if (item?.type === "loot") {
    const lootType = String(item.system?.type?.value ?? "").toLowerCase();
    const lootGroups = {
      art: "lootArt",
      gear: "lootGear",
      gem: "lootGems",
      junk: "lootJunk",
      material: "lootMaterials",
      resource: "lootResources",
      trade: "lootTrade",
      treasure: "lootTreasure"
    };
    if (lootGroups[lootType]) return lootGroups[lootType];
  }
  const useGroup = useItemGroupId(item);
  if (useGroup === "potion") return "potions";
  if (useGroup === "scroll") return "scrolls";
  if (item?.type === "consumable") return "consumables";
  if (item?.type === "weapon") return "weapons";
  if (item?.type === "equipment") return "equipment";
  if (item?.type === "tool") return "tools";
  return "other";
}

function isContainer(item) {
  return item?.type === "container"
    || item?.system?.type?.value === "container";
}

function isSharedContainer(item) {
  return item?.getFlag?.("shared-container", "isShared")
    ?? item?.flags?.["shared-container"]?.isShared
    ?? false;
}

function getSharedOwnerIds(item) {
  const owners = item?.getFlag?.("shared-container", "sharedOwners")
    ?? item?.flags?.["shared-container"]?.sharedOwners
    ?? [];
  return Array.isArray(owners)
    ? owners.map(owner => typeof owner === "string" ? owner : owner?.id).filter(Boolean)
    : [];
}

function containedBy(item) {
  const value = item?.system?.container;
  if (value && typeof value === "object") return value.id ?? value._id ?? null;
  return typeof value === "string" && value ? value : null;
}

function getUseActivity(item) {
  const activities = getActivities(item);
  const usable = activities.filter(activity => {
    const type = getActivationType(activity, item);
    return !type || ["action", "bonus", "special", "reaction"].includes(type);
  });
  return usable.find(activity => ["utility", "heal", "consume"].includes(activity.type))
    ?? usable.find(activity => activity.type !== "attack")
    ?? null;
}

