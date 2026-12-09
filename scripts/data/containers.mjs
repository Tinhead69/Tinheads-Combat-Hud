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
import { canOpenHud, canResolveLocally } from "./permissions.mjs";

/**
 * Personal containers plus the designated party actor's shared containers.
 * Players with observer access can inspect shared contents, while only an
 * actor owner (or the GM) can activate items from that shared inventory.
 * @param {Actor} actor
 * @returns {Array<object>}
 */
export function getContainerOptions(actor) {
  const sources = [];
  if (actor) sources.push({ actor, shared: false });

  const party = designatedPartyActor();
  if (party && party.id !== actor?.id && canOpenHud(party)) {
    sources.push({ actor: party, shared: true });
  }

  const options = [];
  for (const source of sources) {
    for (const item of source.actor.items ?? []) {
      if (!isContainer(item) || containedBy(item)) continue;
      const name = source.shared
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
        shared: source.shared,
        canUse: canResolveLocally(source.actor),
        available: true,
        tooltip: {
          title: name,
          description: source.shared ? t("Containers.SharedHint") : t("Containers.PersonalHint")
        }
      });
    }
  }
  return options.sort((a, b) => a.name.localeCompare(b.name));
}

/** Return only the group actor explicitly designated as the dnd5e party. */
function designatedPartyActor() {
  const party = game.actors?.party;
  if (!party) return null;
  // Foundry/dnd5e expose this as an Actor; guard against non-document values
  // so an unavailable party reference cannot break opening the combat HUD.
  return party.documentName === "Actor" ? party : null;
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

  return items.map(item => {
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
    const canUse = !!containerOption.canUse;
    const attempt = canUse && !depleted
      ? canAttemptUse(activity, item)
      : { ok: false, reason: !canUse ? t("Containers.ReadOnly") : t("Empty.NoItemUses") };
    const isCombatUsable = item.type === "consumable" || !!activity;
    const available = isCombatUsable && attempt.ok;
    const tooltip = sheetItemTooltip(item, {
      activity,
      targets: Number.isFinite(uses) && uses >= 0 ? `×${uses}` : null,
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
}

function isContainer(item) {
  return item?.type === "container" || item?.system?.type?.value === "container";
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
