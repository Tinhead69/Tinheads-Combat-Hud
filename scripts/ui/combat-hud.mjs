/**
 * Viewport-centered radial Combat Hud UI.
 */

import {
  actorFromToken,
  canUseActor,
  getEquippedWeapons,
  getSpellLevels,
  t
} from "../data/actor-options.mjs";
import {
  buildActionRingEntries,
  buildEconomyRingEntries,
  getAttackNestEntries,
  getReadyNestEntries
} from "../data/basic-actions.mjs";
import { getEndTurnState, endCombatTurn } from "../data/combat-turn.mjs";
import { getUsableInventoryItems, layoutUseItemEntries } from "../data/use-items.mjs";
import {
  getClassFeatureOptions,
  getFeatureModeOptions,
  getOtherActionOptions
} from "../data/action-features.mjs";
import {
  getChecksMenuOptions,
  getSavingThrowOptions,
  getSkillOptions,
  getToolOptions
} from "../data/ability-checks.mjs";
import { getContainerContentsOptions, getContainerOptions } from "../data/containers.mjs";
import { getSpecialWeaponOptions } from "../data/weapon-abilities.mjs";
import { getMonsterAttackNestOptions, getMonsterAttackOptions, getMonsterFeatureOptions, getMonsterLegendaryOptions, getMonsterOpportunityAttacks, getMonsterSpellGroups, isMonsterActor } from "../data/monster-hud.mjs";
import { resolveHudOption } from "../data/resolve.mjs";
import { readyHudOption } from "../data/ready-action.mjs";
import { getWarCasterSpellOptions } from "../data/war-caster.mjs";
import {
  centerArcOnIndex,
  mainSectionAngles,
  mainSectionById,
  normalizeMid,
  sectionAnchor,
  sectionWedgePath,
  wedgeAnchor,
  weightedArcSegments
} from "./radial-geometry.mjs";
import { appendDiscArt, appendWedgeArt } from "./wedge-art.mjs";
import { applyIconPalette } from "./icon-color.mjs";
import { applyWedgeColours } from "./wedge-colours.mjs";
import { appendWedgeText, wedgeTextLayout } from "./wedge-text.mjs";
import {
  DRAG_THRESHOLD_PX,
  VIEWPORT_MARGIN,
  clampHudCenter,
  contentOuterRadius,
  defaultHudCenter,
  loadHudPosition,
  saveHudPosition
} from "./hud-placement.mjs";
import { CHROME, spellLevelIcon } from "../data/module-icons.mjs";

import { tooltipText } from "../data/tooltip-text.mjs";

let _clipSeq = 0;
function nextClipId(prefix = "tch-clip") {
  _clipSeq += 1;
  return `${prefix}-${_clipSeq}`;
}

/**
 * Compact SVG viewBox + ring radii (px).
 * Every wedge has the same radial height. Rings are separated by a fixed gap.
 * Keep preview/radial-preview.html RINGS in sync with these values.
 */
export const SIZE = 760;
const CX = SIZE / 2;
const CY = SIZE / 2;
const END_TURN_TOOLTIP_GAP = 10;
/** How long the open ring stays up after the pointer slips off it. */
const COLLAPSE_DELAY_MS = 500;
/** Radial thickness of every wedge, main sections included. */
const WEDGE_DEPTH = 62;
/** Clear gap between neighboring rings. */
const RING_GAP = 6;

/** @type {Readonly<{
 *  hub: number,
 *  mainInner: number, mainOuter: number,
 *  actionInner: number, actionOuter: number,
 *  nest1Inner: number, nest1Outer: number,
 *  nest2Inner: number, nest2Outer: number,
 *  nest3Inner: number, nest3Outer: number,
 *  flatInner: number, flatOuter: number,
 *  flatNestInner: number, flatNestOuter: number,
 *  flatSpellInner: number, flatSpellOuter: number
 * }>} */
const mainInner = 42;
const mainOuter = mainInner + WEDGE_DEPTH;
const actionInner = mainOuter + RING_GAP;
const actionOuter = actionInner + WEDGE_DEPTH;
const nest1Inner = actionOuter + RING_GAP;
const nest1Outer = nest1Inner + WEDGE_DEPTH;
const nest2Inner = nest1Outer + RING_GAP;
const nest2Outer = nest2Inner + WEDGE_DEPTH;
const nest3Inner = nest2Outer + RING_GAP;
const nest3Outer = nest3Inner + WEDGE_DEPTH;
export const RINGS = Object.freeze({
  hub: 34,
  mainInner,
  mainOuter,
  actionInner,
  actionOuter,
  nest1Inner,
  nest1Outer,
  nest2Inner,
  nest2Outer,
  nest3Inner,
  nest3Outer,
  flatInner: actionInner,
  flatOuter: actionOuter,
  flatNestInner: nest1Inner,
  flatNestOuter: nest1Outer,
  flatSpellInner: nest2Inner,
  flatSpellOuter: nest2Outer
});

/** @type {CombatHud|null} */
let activeHud = null;

function wedgeCaption(entry) {
  if (!entry) return "";
  if (entry.usesLabel) return `${entry.name} � ${entry.usesLabel}`;
  return entry.label || entry.name || "";
}

/**
 * Wedges as wide as their captions, on the ring those captions are drawn.
 * @param {string[]} labels
 * @param {{ start: number, end: number }} parent
 * @param {number} inner
 * @param {number} outer
 */
function textSegments(labels, parent, inner, outer) {
  return weightedArcSegments(labels, {
    midAngle: normalizeMid(parent.start, parent.end),
    textRadius: (inner + outer) / 2,
    wedgeDepth: Math.abs(outer - inner)
  });
}

export class CombatHud {
  /**
   * @param {Actor} actor
   * @param {TokenDocument|null} tokenDoc
   */
  constructor(actor, tokenDoc = null) {
    this.actor = actor;
    this.keepOpen = false;
    try {
      this.keepOpen = globalThis.localStorage?.getItem(this._keepOpenStorageKey()) === "true";
    } catch (_) { /* Storage may be unavailable. */ }
    this.tokenDoc = tokenDoc;
    this.root = null;
    this.stage = null;
    this.svg = null;
    this.tooltipEl = null;
    this.position = defaultHudCenter();
    this._drag = null;
    this._onResize = this._onResize.bind(this);
    this.state = {
      section: null,       // action | checks | bonus | reaction
      castSpell: false,
      opportunityOpen: false,
      legendaryOpen: false,
      spellEconomy: "action",
      useItem: false,
      useItemGroup: null,  // potion | scroll nest inside Use Item
      containersOpen: false,
      activeContainer: null,
      activeContainerCategory: null,
      weaponNestId: null,  // special weapon: its attack plus abilities
      useAbility: false,   // weapon ability modes nest open
      featureNestId: null, // multi-mode class feature (Channel Divinity, .)
      checksBranch: null,  // saves | skills nest under Checks
      spellLevel: null,    // number | null
      collapseTimer: null
    };
    /** @type {null|{ actionSegs: object[], actionEntries: object[], levelSegs: object[], levelInfos: object[] }} */
    this._layout = null;
    this._onKeyDown = this._onKeyDown.bind(this);
    this._onActorUpdate = this._onActorUpdate.bind(this);
    this._onCombatUpdate = this._onCombatUpdate.bind(this);
    this._onPauseGame = this._onPauseGame.bind(this);
  }

  /**
   * @param {TokenDocument|Token} tokenLike
   * @returns {CombatHud|null}
   */
  static openForToken(tokenLike) {
    if (game.paused) return null;
    const actor = actorFromToken(tokenLike);
    if (!actor || !canUseActor(actor)) {
      ui.notifications.warn(t("Notify.NoActor"));
      return null;
    }
    return CombatHud.openForActor(actor, tokenLike?.document ?? tokenLike);
  }

  /**
   * @param {Actor} actor
   * @param {TokenDocument|null} tokenDoc
   */
  static openForActor(actor, tokenDoc = null) {
    if (game.paused) return null;
    if (activeHud) activeHud.close();
    const hud = new CombatHud(actor, tokenDoc);
    hud.render();
    activeHud = hud;
    return hud;
  }

  static closeActive() {
    if (activeHud) activeHud.close();
  }

  static refreshWedgeColours() {
    if (activeHud?.root) applyWedgeColours(activeHud.root);
  }

  render() {
    if (game.paused) return;
    this.root = document.createElement("div");
    this.root.className = "tch-root";
    applyWedgeColours(this.root);
    this.root.dataset.tchHud = "1";

    const backdrop = document.createElement("div");
    backdrop.className = "tch-backdrop";
    backdrop.addEventListener("pointerdown", () => {
      if (this._drag?.active || this.keepOpen) return;
      this.close();
    });
    this.root.appendChild(backdrop);

    this.stage = document.createElement("div");
    this.stage.className = "tch-stage";
    this.root.appendChild(this.stage);

    const controls = document.createElement("div");
    controls.className = "tch-controls";
    this.controls = controls;
    const grip = document.createElement("button");
    grip.type = "button";
    grip.className = "tch-controls-grip";
    grip.textContent = "?";
    grip.title = t("Controls.Drag");
    grip.setAttribute("aria-label", t("Controls.Drag"));
    grip.addEventListener("pointerdown", event => {
      if (event.button === 0) this._beginDragGesture(event, "controls");
    });
    controls.addEventListener("pointerdown", event => {
      if (event.target === controls && event.button === 0) this._beginDragGesture(event, "controls");
    });
    const label = document.createElement("label");
    const keepOpen = document.createElement("input");
    keepOpen.type = "checkbox";
    keepOpen.checked = this.keepOpen;
    keepOpen.addEventListener("change", () => this._setKeepOpen(keepOpen.checked));
    label.append(keepOpen, document.createTextNode(t("Controls.KeepOpen")));
    label.title = t("Controls.KeepOpenHint");
    const close = document.createElement("button");
    close.type = "button";
    close.className = "tch-close";
    close.textContent = "�";
    close.title = t("Controls.Close");
    close.setAttribute("aria-label", t("Controls.Close"));
    close.addEventListener("click", () => this.close());
    controls.append(grip, label, close);
    this.root.appendChild(controls);
    this.root.classList.toggle("tch-root--keep-open", this.keepOpen);

    this.svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.svg.classList.add("tch-radial");
    this.svg.setAttribute("width", String(SIZE));
    this.svg.setAttribute("height", String(SIZE));
    this.svg.setAttribute("viewBox", `0 0 ${SIZE} ${SIZE}`);
    this.svg.addEventListener("pointerleave", () => this._scheduleCollapse(null));
    this.svg.addEventListener("pointermove", (ev) => {
      if (!this.tooltipEl?.hidden) this._positionTooltip(ev);
    });
    this.stage.appendChild(this.svg);
    this._renderEndTurnButton();

    this.tooltipEl = document.createElement("div");
    this.tooltipEl.className = "tch-tooltip";
    this.tooltipEl.hidden = true;
    this.root.appendChild(this.tooltipEl);

    document.body.appendChild(this.root);
    try {
      const savedControls = JSON.parse(globalThis.localStorage?.getItem(this._controlsStorageKey()) ?? "null");
      if (Number.isFinite(savedControls?.x) && Number.isFinite(savedControls?.y)) {
        this._placeControls(savedControls.x, savedControls.y);
      }
    } catch (_) { /* Use the default position if storage is unavailable. */ }
    window.addEventListener("keydown", this._onKeyDown);
    window.addEventListener("resize", this._onResize);
    Hooks.on("updateActor", this._onActorUpdate);
    Hooks.on("updateItem", this._onActorUpdate);
    Hooks.on("updateCombat", this._onCombatUpdate);
    Hooks.on("deleteCombat", this._onCombatUpdate);
    Hooks.on("pauseGame", this._onPauseGame);

    const saved = loadHudPosition();
    this.position = saved ? { ...saved } : defaultHudCenter();
    this._applyStagePosition();
    this._clampToViewport(true);
    this._draw();
  }

  close() {
    if (this.state.collapseTimer) {
      clearTimeout(this.state.collapseTimer);
      this.state.collapseTimer = null;
    }
    this._endDragListeners();
    window.removeEventListener("keydown", this._onKeyDown);
    window.removeEventListener("resize", this._onResize);
    Hooks.off("updateActor", this._onActorUpdate);
    Hooks.off("updateItem", this._onActorUpdate);
    Hooks.off("updateCombat", this._onCombatUpdate);
    Hooks.off("deleteCombat", this._onCombatUpdate);
    Hooks.off("pauseGame", this._onPauseGame);
    this.hideTooltip();
    this.root?.remove();
    this.root = null;
    this.stage = null;
    this.endTurnButton = null;
    this.controls = null;
    if (activeHud === this) activeHud = null;
  }

  _keepOpenStorageKey() {
    return `tinheads-combat-hud.keepOpen.${game.world?.id ?? "world"}.${game.user?.id ?? "user"}`;
  }

  _controlsStorageKey() {
    return `${this._keepOpenStorageKey()}.controlsPosition`;
  }

  _placeControls(x, y, persist = false) {
    if (!this.controls) return;
    const rect = this.controls.getBoundingClientRect();
    const margin = 8;
    const position = {
      x: Math.max(margin, Math.min(x, window.innerWidth - rect.width - margin)),
      y: Math.max(margin, Math.min(y, window.innerHeight - rect.height - margin))
    };
    Object.assign(this.controls.style, {
      left: `${position.x}px`, top: `${position.y}px`, right: "auto"
    });
    if (persist) {
      try {
        globalThis.localStorage?.setItem(this._controlsStorageKey(), JSON.stringify(position));
      } catch (_) { /* Moving the controls still works without storage. */ }
    }
  }

  _setKeepOpen(value) {
    this.keepOpen = !!value;
    this.root?.classList.toggle("tch-root--keep-open", this.keepOpen);
    try {
      globalThis.localStorage?.setItem(this._keepOpenStorageKey(), String(this.keepOpen));
    } catch (_) { /* Keep working when storage is unavailable. */ }
  }

  _onPauseGame(paused) {
    if (paused) this.close();
  }

  _onResize() {
    if (!this.root) return;
    this._clampToViewport(true);
    const rect = this.controls?.getBoundingClientRect();
    if (rect) this._placeControls(rect.left, rect.top, true);
  }

  _onKeyDown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      this.close();
    }
  }

  _onActorUpdate(doc) {
    if (!this.root) return;
    const actorId = this.actor.id;
    if (doc?.id === actorId || doc?.parent?.id === actorId || doc?.actor?.id === actorId) {
      this._draw();
    }
  }

  _onCombatUpdate() {
    if (!this.root) return;
    this._draw();
  }

  _draw() {
    if (!this.svg) return;
    this._redrawing = true;
    this._containerOptionsForDraw = null;
    this.svg.replaceChildren();
    _clipSeq = 0;

    // Soft guide circles
    this._circle(RINGS.mainOuter, "rgba(255,255,255,0.08)");
    this._circle(RINGS.actionOuter, "rgba(255,255,255,0.05)");

    this._drawGrabRing();
    this._drawMainRing();
    this._drawHub();
    this.endTurnButton?.setAttribute("aria-disabled", String(!getEndTurnState(this._endTurnSubject()).enabled));

    if (isMonsterActor(this.actor) && (this.state.section === "action" || this.state.section === "bonus" || this.state.section === "reaction")) {
      if (this.state.section !== "action") {
        this.state.attackOpen = false;
        this.state.abilitiesOpen = false;
        this.state.legendaryOpen = false;
      }
      if (this.state.section !== "reaction") this.state.opportunityOpen = false;
      this._drawMonsterAttackRing(this.state.section);
      if (this.state.section === "action" && this.state.attackOpen) {
        this._drawMonsterAttackNest();
      }
      if (this.state.castSpell) {
        this._drawMonsterSpellNest();
      }
      if (this.state.section === "action" && this.state.abilitiesOpen) {
        this._drawMonsterFeatureNest();
      }
      if (this.state.section === "action" && this.state.legendaryOpen) {
        this._drawMonsterLegendaryNest();
      }
      if (this.state.section === "reaction" && this.state.opportunityOpen) {
        this._drawMonsterOpportunityNest();
      }
    } else if (this.state.section === "action") {
      this._drawActionRing();
      if (this.state.readyOpen) this._drawReadyNest();
      else if (this.state.attackOpen) this._drawAttackNest(2);
      else if (this.state.otherOpen) this._drawOtherNest(2);
      else if (this.state.abilitiesOpen) this._drawAbilitiesNest(2);
      else if (this.state.containersOpen) {
        this._drawContainerRing();
        if (this.state.activeContainer) this._drawContainerContentsRing();
      }
      else if (this.state.useItem) {
        this._drawUseItemRing();
        if (this.state.useItemGroup) this._drawUseItemGroupRing();
      }

      if (this.state.readyOpen && this.state.attackOpen) this._drawAttackNest(3);
      if (this.state.weaponNestId) this._drawSpecialWeaponRing();
      if (this.state.featureNestId) this._drawFeatureModeRing();
      if (this.state.castSpell) {
        this._drawSpellLevelRing();
        if (this.state.spellLevel != null) this._drawSpellRing(this.state.spellLevel);
      }
    } else if (this.state.section === "checks") {
      this._drawChecksMenu();
      if (this.state.checksBranch === "saves") this._drawSavingThrowRing();
      else if (this.state.checksBranch === "skills") this._drawSkillRing();
      else if (this.state.checksBranch === "tools") this._drawToolRing();
    } else if (this.state.section === "bonus") {
      this._drawEconomyRing("bonus");
      if (this.state.featureNestId) this._drawFeatureModeRing();
      if (this.state.useItem) {
        this._drawUseItemRing();
        if (this.state.useItemGroup) this._drawUseItemGroupRing();
      }
      if (this.state.castSpell) {
        this._drawSpellLevelRing();
        if (this.state.spellLevel != null) this._drawSpellRing(this.state.spellLevel);
      }
    } else if (this.state.section === "reaction") {
      this._drawEconomyRing("reaction");
      if (this.state.featureNestId) this._drawFeatureModeRing();
      if (this.state.opportunityOpen) {
        this._drawOpportunityNest();
        if (this.state.weaponNestId) this._drawSpecialWeaponRing();
      }
      if (this.state.castSpell) {
        this._drawSpellLevelRing();
        if (this.state.spellLevel != null) this._drawSpellRing(this.state.spellLevel);
      }
    }

    // Nests change the occupied radius - keep arcs on-screen.
    this._clampToViewport(true);
    this._redrawing = false;
  }

  _applyStagePosition() {
    if (!this.stage) return;
    this.stage.style.left = `${this.position.x}px`;
    this.stage.style.top = `${this.position.y}px`;
    this.stage.style.transform = "translate(-50%, -50%)";
  }

  _clampToViewport(persist = false) {
    const radius = contentOuterRadius(this.state, RINGS);
    const next = clampHudCenter(this.position.x, this.position.y, radius);
    if (next.x !== this.position.x || next.y !== this.position.y) {
      this.position = next;
      this._applyStagePosition();
      if (persist) void saveHudPosition(next.x, next.y);
    } else {
      this._applyStagePosition();
    }
  }

  _endDragListeners() {
    if (!this._drag) return;
    window.removeEventListener("pointermove", this._drag.onMove);
    window.removeEventListener("pointerup", this._drag.onUp);
    window.removeEventListener("pointercancel", this._drag.onUp);
    this._drag = null;
    this.root?.classList.remove("tch-root--dragging");
  }

  /**
   * Drag the radial or the separate Keep open controls.
   * @param {PointerEvent} event
   * @param {"grab"|"controls"} source
   * @param {Function} [onDragStart]
   */
  _beginDragGesture(event, source, onDragStart) {
    event.stopPropagation();
    event.preventDefault();
    this._endDragListeners();

    const startX = event.clientX;
    const startY = event.clientY;
    const controlsRect = source === "controls" ? this.controls?.getBoundingClientRect() : null;
    const origin = controlsRect ? { x: controlsRect.left, y: controlsRect.top } : { ...this.position };
    let dragging = false;

    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!dragging && Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX) {
        dragging = true;
        onDragStart?.();
        this.root?.classList.add("tch-root--dragging");
        this.hideTooltip();
      }
      if (!dragging) return;
      if (source === "controls") {
        this._placeControls(origin.x + dx, origin.y + dy);
        return;
      }
      this.position = { x: origin.x + dx, y: origin.y + dy };
      this._clampToViewport();
    };

    const onUp = async () => {
      const wasDragging = dragging;
      this._endDragListeners();
      if (wasDragging) {
        if (source === "controls") {
          const rect = this.controls?.getBoundingClientRect();
          if (rect) this._placeControls(rect.left, rect.top, true);
          return;
        }
        this._clampToViewport(true);
        await saveHudPosition(this.position.x, this.position.y);
        return;
      }
    };

    this._drag = { active: false, onMove, onUp };
    // Mark active only once movement starts - backdrop still works for clicks.
    const wrapMove = (ev) => {
      onMove(ev);
      if (dragging && this._drag) this._drag.active = true;
    };
    this._drag.onMove = wrapMove;
    window.addEventListener("pointermove", wrapMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  async _onEndTurnClick() {
    if (game.paused) {
      this.close();
      return;
    }
    const endTurn = getEndTurnState(this._endTurnSubject());
    if (!endTurn.enabled) {
      ui.notifications.warn(endTurn.reason || t("EndTurn.Unavailable"));
      return;
    }
    try {
      await endCombatTurn(this._endTurnSubject());
      if (!this.keepOpen) this.close();
      else if (this.root) this._draw();
    } catch (err) {
      console.error("Tinhead's Combat Hud | end turn failed", err);
      ui.notifications.warn(err?.message || t("EndTurn.Unavailable"));
    }
  }

  /** Thin ring between hub and main wedges - dedicated drag affordance. */
  _drawGrabRing() {
    const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    g.classList.add("tch-grab");
    g.setAttribute("aria-label", t("Drag.Handle"));
    // Two half-annuli (full 360� path can degenerate in SVG arc flags).
    for (const [start, end] of [[0, 180], [180, 360]]) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.classList.add("tch-grab__ring");
      path.setAttribute(
        "d",
        sectionWedgePath(CX, CY, RINGS.hub + 2, RINGS.mainInner - 2, start, end)
      );
      g.appendChild(path);
    }
    g.addEventListener("pointerdown", (e) => this._beginDragGesture(e, "grab"));
    g.addEventListener("pointerenter", () => {
      this.showTooltip({
        title: t("Drag.Handle"),
        description: t("Drag.Hint")
      }, g);
    });
    g.addEventListener("pointerleave", () => this.hideTooltip());
    this.svg.appendChild(g);
  }

  _resetActionNests() {
    this.state.attackOpen = false;
    this.state.opportunityOpen = false;
    this.state.readyOpen = false;
    this.state.otherOpen = false;
    this.state.abilitiesOpen = false;
    this.state.legendaryOpen = false;
    this.state.castSpell = false;
    this.state.spellEconomy = "action";
    this.state.useItem = false;
    this.state.useItemGroup = null;
    this.state.containersOpen = false;
    this.state.activeContainer = null;
    this.state.activeContainerCategory = null;
    this.state.weaponNestId = null;
    this.state.useAbility = false;
    this.state.featureNestId = null;
    this.state.spellLevel = null;
  }

  _nestKey() {
    const state = this.state;
    return [
      state.attackOpen, state.readyOpen, state.otherOpen, state.abilitiesOpen, state.useItem, state.useItemGroup,
      state.containersOpen, state.activeContainer?.sourceActorUuid, state.activeContainer?.containerId,
      state.activeContainerCategory,
      state.castSpell, state.spellEconomy, state.weaponNestId, state.featureNestId, state.spellLevel
    ].join("|");
  }

  /**
   * Open or close the nest that belongs to this wedge.
   * @param {object} entry
   * @param {"action"|"ready"|"attack"|"abilities"} source
   * @returns {boolean} true when the radial needs a redraw
   */
  _applyHub(entry, source) {
    const before = this._nestKey();
    const kind = entry?.kind;
    if (source === "action") {
      this.state.attackOpen = kind === "attack";
      this.state.readyOpen = kind === "ready";
      this.state.otherOpen = kind === "other";
      this.state.abilitiesOpen = kind === "abilities";
      this.state.useItem = kind === "useItem";
      this.state.containersOpen = kind === "containers";
      this.state.activeContainer = null;
      this.state.activeContainerCategory = null;
      this.state.castSpell = kind === "cast";
      if (kind === "cast") this.state.spellEconomy = entry.economy || "action";
      this.state.weaponNestId = null;
      this.state.featureNestId = null;
      this.state.spellLevel = null;
      this.state.useAbility = false;
    } else if (source === "ready") {
      this.state.attackOpen = kind === "attack";
      this.state.abilitiesOpen = false;
      this.state.castSpell = kind === "cast";
      if (kind === "cast") this.state.spellEconomy = entry.economy || "action";
      this.state.weaponNestId = null;
      this.state.featureNestId = null;
      this.state.spellLevel = null;
      this.state.useAbility = false;
    } else if (source === "attack") {
      this.state.castSpell = kind === "cast";
      this.state.weaponNestId = (kind === "weapon" && entry.hasSpecial) ? entry.id : null;
      this.state.spellLevel = null;
      this.state.useAbility = false;
      this.state.featureNestId = null;
    } else if (source === "abilities" || source === "other") {
      this.state.featureNestId = (kind === "feature" && entry.hasNest) ? entry.id : null;
      this.state.castSpell = false;
      this.state.spellLevel = null;
    }
    return before !== this._nestKey();
  }

  _isNestHub(entry) {
    return entry?.kind === "cast"
      || entry?.kind === "useItem"
      || entry?.kind === "containers"
      || entry?.kind === "attack"
      || entry?.kind === "ready"
      || entry?.kind === "abilities"
      || entry?.kind === "other"
      || (entry?.kind === "weapon" && entry.hasSpecial)
      || (entry?.kind === "feature" && entry.hasNest);
  }

  /**
   * Tooltips belong on sheet items (weapons, spells, features, consumables).
   * Action wedges, hubs, and the four main sections stay quiet.
   * @param {object} entry
   * @returns {object|null}
   */
  _itemTooltip(entry) {
    const kind = entry?.kind;
    if (!entry || ["basic", "attack", "cast", "ready", "other", "abilities", "useItem", "opportunity"].includes(kind)) {
      return null;
    }
    const itemKind = kind === "weapon"
      || kind === "spell"
      || kind === "inventory"
      || kind === "feature"
      || kind === "feature-mode"
      || kind === "weapon-attack"
      || kind === "weapon-ability"
      || !!entry.item;
    if (!itemKind) return null;
    return entry.tooltip || { title: entry.name, description: entry.reason || "" };
  }

  _entryActive(entry) {
    if (entry.kind === "attack") {
      return this.state.attackOpen && (this.state.readyOpen ? entry.id === "ready-attack" : entry.id === "attack");
    }
    if (entry.kind === "abilities") return this.state.abilitiesOpen && entry.id === "abilities";
    if (entry.kind === "other") return this.state.otherOpen && entry.id === "other";
    return (entry.kind === "ready" && this.state.readyOpen)
      || (entry.kind === "cast" && this.state.castSpell)
      || (entry.kind === "useItem" && this.state.useItem)
      || (entry.kind === "containers" && this.state.containersOpen)
      || (entry.kind === "weapon" && entry.id === this.state.weaponNestId)
      || (entry.kind === "feature" && entry.id === this.state.featureNestId);
  }

  _band(depth) {
    if (depth <= 1) return { inner: RINGS.actionInner, outer: RINGS.actionOuter };
    if (depth === 2) return { inner: RINGS.nest1Inner, outer: RINGS.nest1Outer };
    if (depth === 3) return { inner: RINGS.nest2Inner, outer: RINGS.nest2Outer };
    return { inner: RINGS.nest3Inner, outer: RINGS.nest3Outer };
  }

  _resetChecksNests() {
    this.state.checksBranch = null;
  }

  /**
   * Distance from the radial center to the pointer, in SVG units.
   * @param {PointerEvent} ev
   * @returns {number}
   */
  _pointerRadius(ev) {
    if (!this.svg || ev?.clientX == null) return Infinity;
    const pt = this.svg.createSVGPoint();
    pt.x = ev.clientX;
    pt.y = ev.clientY;
    const ctm = this.svg.getScreenCTM();
    if (!ctm) return Infinity;
    const p = pt.matrixTransform(ctm.inverse());
    return Math.hypot(p.x - CX, p.y - CY);
  }

  _circle(r, stroke) {
    const c = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    c.setAttribute("cx", String(CX));
    c.setAttribute("cy", String(CY));
    c.setAttribute("r", String(r));
    c.setAttribute("fill", "none");
    c.setAttribute("stroke", stroke);
    c.setAttribute("stroke-width", "1");
    c.style.pointerEvents = "none";
    this.svg.appendChild(c);
  }

  _endTurnSubject() {
    return this.tokenDoc ?? this.actor ?? null;
  }

  _renderEndTurnButton() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "tch-end-turn";
    button.textContent = t("EndTurn.Label");
    let dragged = false;
    button.addEventListener("pointerdown", event => {
      if (event.button !== 0 || !event.isPrimary) return;
      dragged = false;
      button.setPointerCapture(event.pointerId);
      this._beginDragGesture(event, "grab", () => { dragged = true; });
    });
    button.addEventListener("click", event => {
      if (event.detail === 0 || !dragged) void this._onEndTurnClick();
    });
    button.addEventListener("pointerenter", () => {
      this._clearCollapse();
      const endTurn = getEndTurnState(this._endTurnSubject());
      this.showTooltip({
        title: t("EndTurn.Label"),
        description: endTurn.enabled ? t("EndTurn.Hint") : (endTurn.reason || t("EndTurn.Unavailable"))
      }, button);
    });
    button.addEventListener("pointerleave", () => {
      this.hideTooltip();
      this._scheduleCollapse(null);
    });
    this.endTurnButton = button;
    this.stage.appendChild(button);
  }

  _drawHub() {
    const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    g.classList.add("tch-hub", "tch-hub--has-art");
    g.setAttribute("aria-label", t("Drag.Handle"));
    g.addEventListener("pointerdown", event => this._beginDragGesture(event, "grab"));

    // Art under disk tint (circular clip).
    appendDiscArt(g, {
      cx: CX,
      cy: CY,
      r: RINGS.hub,
      img: CHROME.endTurn,
      clipId: nextClipId("tch-hub")
    });

    const disk = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    disk.classList.add("tch-hub__disk");
    disk.setAttribute("cx", String(CX));
    disk.setAttribute("cy", String(CY));
    disk.setAttribute("r", String(RINGS.hub));
    g.appendChild(disk);

    this.svg.appendChild(g);
  }

  _drawMainRing() {
    const sections = [
      {
        id: "action",
        label: t("Sections.Action"),
        img: CHROME.action,
        hint: t("Sections.ActionHint")
      },
      {
        id: "checks",
        label: t("Sections.Checks"),
        img: CHROME.checks,
        hint: isMonsterActor(this.actor) ? t("Sections.ChecksHintMonster") : t("Sections.ChecksHint")
      },
      {
        id: "bonus",
        label: t("Sections.BonusAction"),
        img: CHROME.bonus,
        hint: t("Sections.BonusHint")
      },
      {
        id: "reaction",
        label: t("Sections.Reaction"),
        img: CHROME.reaction,
        hint: t("Sections.ReactionHint")
      }
    ];
    const angles = mainSectionAngles();

    for (const section of sections) {
      const ang = angles.find(a => a.id === section.id);
      const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
      g.classList.add(
        "tch-segment",
        "tch-segment--main",
        "tch-segment--has-art",
        `tch-economy--${section.id}`
      );
      if (this.state.section === section.id) g.classList.add("tch-segment--active");
      g.dataset.section = section.id;
      g.dataset.economy = section.id;

      const d = sectionWedgePath(
        CX, CY, RINGS.mainInner, RINGS.mainOuter, ang.start, ang.end
      );

      appendWedgeArt(g, {
        d,
        img: section.img,
        inner: RINGS.mainInner,
        outer: RINGS.mainOuter,
        start: ang.start,
        end: ang.end,
        cx: CX,
        cy: CY,
        clipId: nextClipId(`tch-main-${section.id}`)
      });

      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.classList.add("tch-segment__fill");
      path.setAttribute("d", d);
      g.appendChild(path);

      const anchor = sectionAnchor(
        CX, CY,
        (RINGS.mainInner + RINGS.mainOuter) / 2,
        ang.start, ang.end
      );

      const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
      text.classList.add("tch-segment__label");
      text.setAttribute("x", String(anchor.x));
      text.setAttribute("y", String(anchor.y));
      text.textContent = section.label;
      g.appendChild(text);

      g.addEventListener("pointerenter", (ev) => {
        this._clearCollapse();
        // Already on this section. Rebuilding the ring must not pick an ability
        // that happens to sit under the pointer still on the Checks wedge.
        if (this.state.section === section.id) {
          if (section.id === "checks" && this._pointerRadius(ev) < RINGS.actionInner && this.state.checksBranch) {
            this.state.checksBranch = null;
            this._draw();
          }
          return;
        }
        this.state.section = section.id;
        if (section.id !== "action") this._resetActionNests();
        if (section.id === "checks") this.state.checksBranch = null;
        else this._resetChecksNests();
        this._draw();
      });
      g.addEventListener("pointerleave", (ev) => {
        this.hideTooltip();
        if (!this._relatedTargetInHud(ev)) this._scheduleCollapse(null);
      });

      this.svg.appendChild(g);
    }
  }

  /**
   * Monster sheet. Action is Attack, Legendary, Cast Spell, and Features when the creature
   * has more than attacks. Legendary appears only when the creature has legendary actions.
   * Reaction always includes Attack of Opportunity.
   * @param {"action"|"bonus"|"reaction"} activation
   */
  _drawMonsterAttackRing(activation) {
    const entries = getMonsterAttackOptions(this.actor, activation);
    const group = this._ringGroup(activation);
    const main = mainSectionById(activation);
    const inner = RINGS.actionInner;
    const outer = RINGS.actionOuter;

    if (!entries.length) {
      const msg = activation === "bonus"
        ? t("Empty.NoBonusActions")
        : activation === "reaction"
          ? t("Empty.NoReactionAttacks")
          : t("Empty.NoActionAttacks");
      this._emptyLabel(group, msg, (inner + outer) / 2);
      this.svg.appendChild(group);
      return;
    }

    const segs = textSegments(
      entries.map(wedgeCaption),
      main,
      inner,
      outer
    );
    this._layout = { ...(this._layout || {}) };
    entries.forEach((opt, i) => {
      const seg = segs[i];
      const isOpportunity = opt.kind === "opportunity";
      const isAttackHub = opt.kind === "attack";
      const isLegendary = opt.kind === "legendary";
      const isCast = opt.kind === "cast";
      const isFeatures = opt.kind === "abilities";
      const isHub = isOpportunity || isAttackHub || isLegendary || isCast || isFeatures;
      if (isOpportunity) this._layout.opportunitySeg = seg;
      if (isAttackHub) this._layout.monsterAttackSeg = seg;
      if (isLegendary) this._layout.monsterLegendarySeg = seg;
      if (isCast) {
        this._layout.castSeg = seg;
        this._layout.castDepth = 1;
      }
      if (isFeatures) this._layout.monsterFeatureSeg = seg;
      const g = this._leafSegment({
        start: seg.start,
        end: seg.end,
        inner,
        outer,
        caption: opt.usesLabel ? `${opt.name} � ${opt.usesLabel}` : opt.name,
        img: opt.img,
        itemArt: !isHub,
        unavailable: opt.available === false,
        active: (isOpportunity && this.state.opportunityOpen)
          || (isAttackHub && this.state.attackOpen)
          || (isLegendary && this.state.legendaryOpen)
          || (isCast && this.state.castSpell)
          || (isFeatures && this.state.abilitiesOpen)
      });

      g.addEventListener("pointerenter", (ev) => {
        this._clearCollapse();
        if (isOpportunity) {
          if (!this.state.opportunityOpen) {
            this.state.opportunityOpen = true;
            this.state.castSpell = false;
            this.state.spellLevel = null;
            this.state.weaponNestId = null;
            this._draw();
          }
        } else if (isAttackHub) {
          if (!this.state.attackOpen || this.state.castSpell || this.state.abilitiesOpen || this.state.legendaryOpen) {
            this.state.attackOpen = true;
            this.state.castSpell = false;
            this.state.spellLevel = null;
            this.state.abilitiesOpen = false;
            this.state.legendaryOpen = false;
            this.state.weaponNestId = null;
            this._draw();
          }
        } else if (isLegendary) {
          if (!this.state.legendaryOpen || this.state.attackOpen || this.state.castSpell || this.state.abilitiesOpen) {
            this.state.legendaryOpen = true;
            this.state.attackOpen = false;
            this.state.castSpell = false;
            this.state.spellLevel = null;
            this.state.abilitiesOpen = false;
            this.state.weaponNestId = null;
            this._draw();
          }
        } else if (isCast) {
          if (!this.state.castSpell || this.state.attackOpen || this.state.abilitiesOpen || this.state.legendaryOpen) {
            this.state.castSpell = true;
            this.state.opportunityOpen = false;
            this.state.spellEconomy = opt.economy || "action";
            this.state.spellLevel = null;
            this.state.attackOpen = false;
            this.state.abilitiesOpen = false;
            this.state.legendaryOpen = false;
            this.state.weaponNestId = null;
            this._draw();
          }
        } else if (isFeatures) {
          if (!this.state.abilitiesOpen || this.state.attackOpen || this.state.castSpell || this.state.legendaryOpen) {
            this.state.abilitiesOpen = true;
            this.state.attackOpen = false;
            this.state.castSpell = false;
            this.state.spellLevel = null;
            this.state.legendaryOpen = false;
            this.state.weaponNestId = null;
            this._draw();
          }
        } else if (this.state.opportunityOpen || this.state.attackOpen || this.state.castSpell || this.state.abilitiesOpen || this.state.legendaryOpen) {
          this.state.opportunityOpen = false;
          this.state.attackOpen = false;
          this.state.castSpell = false;
          this.state.spellLevel = null;
          this.state.abilitiesOpen = false;
          this.state.legendaryOpen = false;
          this.state.weaponNestId = null;
          this._draw();
        }
        if (isHub) this.hideTooltip();
        else this.showTooltip(opt.tooltip || { title: opt.name }, g, ev);
      });
      g.addEventListener("pointermove", (ev) => this._positionTooltip(ev));
      g.addEventListener("pointerleave", (ev) => {
        this.hideTooltip();
        if (!this._relatedTargetInHud(ev)) this._scheduleCollapse(activation);
      });
      g.addEventListener("pointerdown", async (ev) => {
        ev.stopPropagation();
        if (isLegendary) {
          if (!this.state.legendaryOpen) {
            this.state.legendaryOpen = true;
            this.state.attackOpen = false;
            this.state.castSpell = false;
            this.state.spellLevel = null;
            this.state.abilitiesOpen = false;
            this.state.weaponNestId = null;
            this._draw();
          }
          return;
        }
        if (isOpportunity || isAttackHub || isCast || isFeatures) return;
        await this._onLeafClick(opt);
      });

      group.appendChild(g);
    });

    this.svg.appendChild(group);
  }

  /**
   * Attack nest: the creature's action attacks.
   */
  _drawMonsterAttackNest() {
    const entries = getMonsterAttackNestOptions(this.actor);
    this._drawChoiceRing(entries, {
      depth: 2,
      parent: this._layout?.monsterAttackSeg ?? mainSectionById("action"),
      source: "attack",
      groupName: "monster-attack-nest",
      store: "attack",
      empty: t("Empty.NoActionAttacks")
    });
  }

  /**
   * Outer radial: one wedge per legendary action.
   */
  _drawMonsterLegendaryNest() {
    const entries = getMonsterLegendaryOptions(this.actor);
    const parent = this._layout?.monsterLegendarySeg ?? mainSectionById("action");
    const inner = RINGS.nest1Inner;
    const outer = RINGS.nest1Outer;
    const group = this._ringGroup("monster-legendary");
    if (!entries.length) {
      this._emptyLabel(group, t("Empty.NoLegendaryActions"), (inner + outer) / 2);
      this.svg.appendChild(group);
      return;
    }

    const segs = textSegments(entries.map(entry => entry.name), parent, inner, outer);
    entries.forEach((entry, index) => {
      const seg = segs[index];
      const g = this._leafSegment({
        start: seg.start,
        end: seg.end,
        inner,
        outer,
        caption: entry.name,
        img: entry.img,
        itemArt: true,
        unavailable: entry.available === false
      });
      g.addEventListener("pointerenter", (ev) => {
        this._clearCollapse();
        this.showTooltip(entry.tooltip || { title: entry.name }, g, ev);
      });
      g.addEventListener("pointermove", (ev) => this._positionTooltip(ev));
      g.addEventListener("pointerleave", (ev) => {
        this.hideTooltip();
        if (!this._relatedTargetInHud(ev)) this._scheduleCollapse("legendary");
      });
      g.addEventListener("pointerdown", async (ev) => {
        ev.stopPropagation();
        await this._onLeafClick(entry);
      });
      group.appendChild(g);
    });
    this.svg.appendChild(group);
  }

  /**
   * Cast Spell: at-will and innate groups, then any slotted levels.
   * One group lists its spells directly.
   */
  _drawMonsterSpellNest() {
    const groups = getMonsterSpellGroups(this.actor, this.state.spellEconomy || "action");
    const parent = this._layout?.castSeg ?? mainSectionById(this.state.spellEconomy || "action");
    if (!groups.length) return;
    if (groups.length === 1) {
      this._drawMonsterSpellList(groups[0].spells, parent, RINGS.nest1Inner, RINGS.nest1Outer, "level");
      return;
    }

    const group = this._ringGroup("monster-spell-groups");
    const segs = textSegments(
      groups.map(entry => entry.label),
      parent,
      RINGS.nest1Inner,
      RINGS.nest1Outer
    );
    this._layout.levelSegs = segs;
    this._layout.levelInfos = groups;
    groups.forEach((entry, i) => {
      const seg = segs[i];
      const g = this._leafSegment({
        start: seg.start,
        end: seg.end,
        inner: RINGS.nest1Inner,
        outer: RINGS.nest1Outer,
        caption: entry.label,
        img: CHROME.castSpell,
        active: this.state.spellLevel === entry.id
      });
      g.addEventListener("pointerenter", (ev) => {
        this._clearCollapse();
        if (this.state.spellLevel !== entry.id) {
          this.state.spellLevel = entry.id;
          this._draw();
        }
        this.hideTooltip();
      });
      g.addEventListener("pointerleave", (ev) => {
        this.hideTooltip();
        if (!this._relatedTargetInHud(ev)) this._scheduleCollapse("cast");
      });
      g.addEventListener("pointerdown", (ev) => {
        ev.stopPropagation();
      });
      group.appendChild(g);
    });
    this.svg.appendChild(group);

    if (this.state.spellLevel == null) return;
    const selected = groups.findIndex(entry => entry.id === this.state.spellLevel);
    const spellParent = selected >= 0 && segs[selected] ? segs[selected] : parent;
    const spells = selected >= 0 ? groups[selected].spells : [];
    this._drawMonsterSpellList(spells, spellParent, RINGS.nest2Inner, RINGS.nest2Outer, "level");
  }

  /**
   * @param {Array<object>} spells
   * @param {{ start: number, end: number }} parent
   * @param {number} inner
   * @param {number} outer
   * @param {string} collapseKeep
   */
  _drawMonsterSpellList(spells, parent, inner, outer, collapseKeep) {
    const group = this._ringGroup("monster-spells");
    if (!spells.length) {
      this._emptyLabel(group, t("Empty.NoSpellsAtLevel"), (inner + outer) / 2);
      this.svg.appendChild(group);
      return;
    }
    const segs = textSegments(spells.map(spell => spell.name), parent, inner, outer);
    spells.forEach((spell, i) => {
      const seg = segs[i];
      const g = this._leafSegment({
        start: seg.start,
        end: seg.end,
        inner,
        outer,
        caption: spell.name,
        img: spell.img,
        itemArt: true,
        unavailable: spell.available === false
      });
      g.addEventListener("pointerenter", (ev) => {
        this._clearCollapse();
        this.showTooltip(spell.tooltip || { title: spell.name }, g, ev);
      });
      g.addEventListener("pointermove", (ev) => this._positionTooltip(ev));
      g.addEventListener("pointerleave", (ev) => {
        this.hideTooltip();
        if (!this._relatedTargetInHud(ev)) this._scheduleCollapse(collapseKeep);
      });
      g.addEventListener("pointerdown", async (ev) => {
        ev.stopPropagation();
        await this._onLeafClick(spell);
      });
      group.appendChild(g);
    });
    this.svg.appendChild(group);
  }

  /**
   * Special abilities and other non-attack actions.
   */
  _drawMonsterFeatureNest() {
    const entries = getMonsterFeatureOptions(this.actor);
    this._drawChoiceRing(entries, {
      depth: 2,
      parent: this._layout?.monsterFeatureSeg ?? mainSectionById("action"),
      source: "abilities",
      groupName: "monster-features",
      store: "abilities",
      empty: t("Empty.NoFeatureModes")
    });
  }

  /**
   * Opportunity attacks use the monster's action attacks.
   */
  _drawMonsterOpportunityNest() {
    const entries = [...getMonsterOpportunityAttacks(this.actor), ...getWarCasterSpellOptions(this.actor)];
    this._drawChoiceRing(entries, {
      depth: 2,
      parent: this._layout?.opportunitySeg ?? mainSectionById("reaction"),
      source: "attack",
      groupName: "opportunity-attack",
      store: "attack",
      empty: t("Empty.NoActionAttacks"),
      band: { inner: RINGS.flatNestInner, outer: RINGS.flatNestOuter }
    });
  }

  _drawActionRing() {
    const entries = buildActionRingEntries(this.actor, getEquippedWeapons(this.actor));
    this._containerOptionsForDraw = getContainerOptions(this.actor);
    if (this._containerOptionsForDraw.length) {
      entries.push({
        kind: "containers",
        id: "containers",
        name: t("Containers.Label"),
        img: CHROME.useItem,
        available: true,
        tooltip: {
          title: t("Containers.Label"),
          description: t("Containers.Hint")
        }
      });
    }
    const actionMain = mainSectionById("action");
    this._drawChoiceRing(entries, {
      depth: 1,
      parent: actionMain,
      source: "action",
      groupName: "action",
      store: "action",
      centerOnId: "attack"
    });
  }

  _drawReadyNest() {
    const entries = getReadyNestEntries(this.actor);
    this._drawChoiceRing(entries, {
      depth: 2,
      parent: this._parentSeg("ready"),
      source: "ready",
      groupName: "ready"
    });
  }

  _drawAttackNest(depth) {
    const weapons = getEquippedWeapons(this.actor);
    const entries = getAttackNestEntries(this.actor, weapons);
    const parent = depth >= 3
      ? (this._layout?.readyAttackSeg ?? this._parentSeg("attack"))
      : this._parentSeg("attack");
    this._drawChoiceRing(entries, {
      depth,
      parent,
      source: "attack",
      groupName: "attack-nest",
      store: "attack"
    });
  }

  _drawOtherNest(depth) {
    const entries = getOtherActionOptions(this.actor);
    const parent = this._parentSeg("other");
    this._layout = { ...(this._layout || {}), featureDepth: depth };
    this._drawChoiceRing(entries, {
      depth,
      parent,
      source: "other",
      groupName: "other",
      store: "other",
      empty: t("Empty.NoOtherActions")
    });
  }

  _drawAbilitiesNest(depth) {
    const entries = getClassFeatureOptions(this.actor, "action");
    const parent = depth >= 3
      ? (this._layout?.readyOtherSeg ?? this._parentSeg("abilities"))
      : this._parentSeg("abilities");
    this._layout = { ...(this._layout || {}), featureDepth: depth };
    this._drawChoiceRing(entries, {
      depth,
      parent,
      source: "abilities",
      groupName: "abilities",
      store: "abilities",
      empty: t("Empty.NoFeatureModes")
    });
  }

  _drawContainerRing() {
    const entries = this._containerOptionsForDraw ?? getContainerOptions(this.actor);
    const parent = this._parentSeg("containers");
    const inner = RINGS.nest1Inner;
    const outer = RINGS.nest1Outer;
    const group = this._ringGroup("containers");
    if (!entries.length) {
      this._emptyLabel(group, t("Containers.Empty"), (inner + outer) / 2);
      this.svg.appendChild(group);
      return;
    }

    const segs = textSegments(entries.map(entry => entry.name), parent, inner, outer);
    entries.forEach((entry, index) => {
      const seg = segs[index];
      const selected = this.state.activeContainer?.sourceActorUuid === entry.sourceActorUuid
        && this.state.activeContainer?.containerId === entry.containerId;
      if (selected) this._layout = { ...(this._layout || {}), containerSeg: seg };
      const g = this._leafSegment({
        start: seg.start,
        end: seg.end,
        inner,
        outer,
        caption: entry.name,
        img: entry.img,
        itemArt: true,
        active: selected
      });
      g.addEventListener("pointerenter", ev => {
        this._clearCollapse();
        if (!selected) {
          this.state.activeContainer = entry;
          this.state.activeContainerCategory = null;
          this._draw();
        }
        this.showTooltip(entry.tooltip, g, ev);
      });
      g.addEventListener("pointermove", ev => this._positionTooltip(ev));
      g.addEventListener("pointerleave", ev => {
        this.hideTooltip();
        if (!this._relatedTargetInHud(ev)) this._scheduleCollapse("containers");
      });
      g.addEventListener("pointerdown", ev => ev.stopPropagation());
      group.appendChild(g);
    });
    this.svg.appendChild(group);
  }

  _drawContainerContentsRing() {
    const active = this.state.activeContainer;
    const entries = getContainerContentsOptions(active);
    const parent = active.containerDepth > 1
      ? (this._layout?.containerContentSeg ?? this._layout?.containerSeg ?? this._parentSeg("containers"))
      : (this._layout?.containerSeg ?? this._parentSeg("containers"));
    const depth = (active.containerDepth ?? 1) + 2;
    const { inner, outer } = this._band(depth);
    const group = this._ringGroup("container-contents");
    if (!entries.length) {
      this._emptyLabel(group, t("Containers.EmptyContents"), (inner + outer) / 2);
      this.svg.appendChild(group);
      return;
    }

    const drawEntries = (list, segmentParent, bandInner, bandOuter, groupName, isCategoryRing = false) => {
      const ring = isCategoryRing ? group : this._ringGroup(groupName);
      const segs = textSegments(list.map(entry => entry.name), segmentParent, bandInner, bandOuter);
      list.forEach((entry, index) => {
        const seg = segs[index];
        const isCategory = entry.kind === "container-category";
        const isContainer = entry.kind === "container";
        const isActiveCategory = isCategory && this.state.activeContainerCategory === entry.id;
        if (isContainer && this.state.activeContainer?.sourceActorUuid === entry.sourceActorUuid
          && this.state.activeContainer?.containerId === entry.containerId) {
          this._layout = { ...(this._layout || {}), containerContentSeg: seg };
        }
        if (isActiveCategory) this._layout = { ...(this._layout || {}), containerCategorySeg: seg };
        const g = this._leafSegment({
          start: seg.start,
          end: seg.end,
          inner: bandInner,
          outer: bandOuter,
          caption: entry.name,
          img: entry.img,
          itemArt: true,
          unavailable: !isContainer && !isCategory && entry.available === false,
          active: isActiveCategory || (isContainer && this.state.activeContainer?.containerId === entry.containerId)
        });
        g.addEventListener("pointerenter", ev => {
          this._clearCollapse();
          if (isCategory && this.state.activeContainerCategory !== entry.id) {
            this.state.activeContainerCategory = entry.id;
            this._layout = { ...(this._layout || {}), containerCategorySeg: seg };
            this._draw();
          } else if (isContainer && (this.state.activeContainer?.containerId !== entry.containerId
            || this.state.activeContainer?.sourceActorUuid !== entry.sourceActorUuid)) {
            this.state.activeContainer = entry;
            this.state.activeContainerCategory = null;
            this._layout = { ...(this._layout || {}), containerContentSeg: seg };
            this._draw();
          }
          this.showTooltip(entry.tooltip, g, ev);
        });
        g.addEventListener("pointermove", ev => this._positionTooltip(ev));
        g.addEventListener("pointerleave", ev => {
          this.hideTooltip();
          if (!this._relatedTargetInHud(ev)) this._scheduleCollapse("containers");
        });
        g.addEventListener("pointerdown", async ev => {
          ev.stopPropagation();
          if (isCategory) {
            this.state.activeContainerCategory = entry.id;
            this._layout = { ...(this._layout || {}), containerCategorySeg: seg };
            this._draw();
            return;
          }
          if (isContainer) return;
          await this._onLeafClick(entry);
        });
        ring.appendChild(g);
      });
      if (!isCategoryRing) this.svg.appendChild(ring);
    };

    drawEntries(entries, parent, inner, outer, "container-contents", true);
    const selectedCategory = entries.find(entry => entry.kind === "container-category"
      && entry.id === this.state.activeContainerCategory);
    if (selectedCategory?.items?.length) {
      const childBand = this._band(depth + 1);
      const categoryParent = this._layout?.containerCategorySeg ?? parent;
      drawEntries(selectedCategory.items, categoryParent, childBand.inner, childBand.outer,
        "container-category-contents");
    }
    this.svg.appendChild(group);
  }

  _drawOpportunityNest() {
    const entries = getAttackNestEntries(this.actor, getEquippedWeapons(this.actor));
    entries.push(...getWarCasterSpellOptions(this.actor));
    this._drawChoiceRing(entries, {
      depth: 2,
      parent: this._layout?.opportunitySeg ?? mainSectionById("reaction"),
      source: "attack",
      groupName: "opportunity-attack",
      store: "attack",
      band: { inner: RINGS.flatNestInner, outer: RINGS.flatNestOuter }
    });
  }

  _drawSpecialWeaponRing() {
    const entries = this._layout?.attackEntries ?? [];
    const segs = this._layout?.attackSegs ?? [];
    const idx = entries.findIndex(entry => entry.id === this.state.weaponNestId);
    const weapon = entries[idx];
    if (!weapon) return;
    const parent = segs[idx] ?? this._parentSeg("attack");
    const onReaction = this.state.section === "reaction";
    const [attack, ...options] = getSpecialWeaponOptions(weapon);
    // Keep the abilities in order around the Attack wedge.
    if (attack) options.splice(Math.floor(options.length / 2), 0, attack);
    this._drawChoiceRing(options, {
      depth: (this._layout?.attackDepth ?? 2) + 1,
      parent,
      source: "weapon",
      groupName: "weapon-special",
      centerOnId: "weapon-attack",
      band: onReaction ? { inner: RINGS.flatSpellInner, outer: RINGS.flatSpellOuter } : undefined
    });
  }

  /**
   * @param {Array<object>} entries
   * @param {{
   *   depth: number,
   *   parent: { start: number, end: number },
   *   source: string,
   *   groupName: string,
   *   store?: string,
   *   empty?: string,
   *   centerOnId?: string,
   *   spanDeg?: number,
   *   band?: { inner: number, outer: number }
   * }} cfg
   */
  _drawChoiceRing(entries, cfg) {
    const band = cfg.band ?? this._band(cfg.depth);
    const group = this._ringGroup(cfg.groupName, cfg.source === "action" ? "action" : this.state.section);
    const parent = cfg.parent ?? mainSectionById("action");
    if (!entries.length) {
      const mid = (band.inner + band.outer) / 2;
      this._emptyLabel(group, cfg.empty || t("Empty.NoEquippedWeapons"), mid);
      this.svg.appendChild(group);
      return;
    }

    const labels = entries.map(wedgeCaption);
    const mid = normalizeMid(parent.start, parent.end);
    let segs = weightedArcSegments(labels, {
      midAngle: mid,
      textRadius: (band.inner + band.outer) / 2,
      wedgeDepth: Math.abs(band.outer - band.inner),
      ...(Number.isFinite(cfg.spanDeg) ? { fixedSpanDeg: cfg.spanDeg } : {})
    });
    if (cfg.centerOnId) {
      const centerIndex = entries.findIndex(entry => entry.kind === cfg.centerOnId || entry.id === cfg.centerOnId);
      if (centerIndex >= 0) segs = centerArcOnIndex(segs, centerIndex, parent.start, parent.end);
    }

    if (cfg.store === "action") {
      this._layout = {
        actionSegs: segs,
        actionEntries: entries,
        levelSegs: [],
        levelInfos: []
      };
    } else if (cfg.store === "attack") {
      this._layout = {
        ...(this._layout || {}),
        attackEntries: entries,
        attackSegs: segs,
        attackDepth: cfg.depth
      };
    } else if (cfg.store === "abilities" || cfg.store === "other") {
      const key = cfg.store === "other" ? "other" : "ability";
      this._layout = {
        ...(this._layout || {}),
        [`${key}Entries`]: entries,
        [`${key}Segs`]: segs,
        featureDepth: cfg.depth
      };
    }

    entries.forEach((entry, index) => {
      const seg = segs[index] ?? segs[0];
      if (entry.kind === "cast") {
        this._layout.castSeg = seg;
        this._layout.castDepth = cfg.depth;
      }
      if (cfg.source === "ready" && entry.kind === "attack") this._layout.readyAttackSeg = seg;
      if (cfg.source === "ready" && entry.kind === "abilities") this._layout.readyOtherSeg = seg;

      const hub = this._isNestHub(entry);
      const onAction = cfg.depth <= 1 && hub && entry.kind !== "weapon" && entry.kind !== "feature";
      const caption = entry.usesLabel ? `${entry.name} � ${entry.usesLabel}` : entry.name;
      const g = this._leafSegment({
        start: seg.start,
        end: seg.end,
        inner: band.inner,
        outer: band.outer,
        label: onAction ? entry.name : "",
        caption: onAction ? "" : caption,
        img: entry.img,
        itemArt: usesSheetIcon(entry.kind),
        unavailable: entry.available === false,
        active: this._entryActive(entry)
      });

      g.addEventListener("pointerenter", (ev) => {
        this._clearCollapse();
        const changed = cfg.source === "weapon" ? false : this._applyHub(entry, cfg.source);
        if (changed) this._draw();
        const tip = this._itemTooltip(entry);
        if (tip) this.showTooltip(tip, g, ev);
        else this.hideTooltip();
      });
      g.addEventListener("pointerleave", (ev) => {
        this.hideTooltip();
        if (!this._relatedTargetInHud(ev)) this._scheduleCollapse(cfg.source === "weapon" ? "weapon" : cfg.source);
      });
      g.addEventListener("pointerdown", async (ev) => {
        ev.stopPropagation();
        if (hub) return;
        await this._onLeafClick(entry);
      });

      group.appendChild(g);
    });

    this.svg.appendChild(group);
  }
  _featureById(id) {
    return (this._layout?.otherEntries ?? []).find(e => e.id === id)
      ?? (this._layout?.abilityEntries ?? []).find(e => e.id === id)
      ?? (this._layout?.actionEntries ?? []).find(e => e.id === id)
      ?? (this._layout?.economyEntries ?? []).find(e => e.id === id)
      ?? null;
  }

  _parentSegForFeature(feature) {
    const otherEntries = this._layout?.otherEntries ?? [];
    const otherSegs = this._layout?.otherSegs ?? [];
    const otherIdx = otherEntries.findIndex(entry => entry.id === feature.id);
    if (otherIdx >= 0 && otherSegs[otherIdx]) return otherSegs[otherIdx];
    const abilityEntries = this._layout?.abilityEntries ?? [];
    const abilitySegs = this._layout?.abilitySegs ?? [];
    const abilityIdx = abilityEntries.findIndex(entry => entry.id === feature.id);
    if (abilityIdx >= 0 && abilitySegs[abilityIdx]) return abilitySegs[abilityIdx];
    if (this.state.section === "action") return this._parentSegByEntryId(feature.id);
    const entries = this._layout?.economyEntries ?? [];
    const segs = this._layout?.economySegs ?? [];
    const idx = entries.findIndex(e => e.id === feature.id);
    if (idx >= 0 && segs[idx]) return segs[idx];
    return mainSectionById(this.state.section === "reaction" ? "reaction" : "bonus");
  }

  _drawFeatureModeRing() {
    const feature = this._featureById(this.state.featureNestId);
    if (!feature) return;
    const modes = getFeatureModeOptions(feature);
    const group = this._ringGroup("feature-modes");
    const parent = this._parentSegForFeature(feature);
    const onEconomy = this.state.section === "bonus" || this.state.section === "reaction";
    const band = onEconomy
      ? { inner: RINGS.flatNestInner, outer: RINGS.flatNestOuter }
      : this._band((this._layout?.featureDepth ?? 1) + 1);

    if (!modes.length) {
      this._emptyLabel(group, t("Empty.NoFeatureModes"), (band.inner + band.outer) / 2);
      this.svg.appendChild(group);
      return;
    }

    const segs = textSegments(modes.map(wedgeCaption), parent, band.inner, band.outer);
    modes.forEach((opt, i) => {
      const seg = segs[i];
      const caption = opt.usesLabel ? `${opt.name} � ${opt.usesLabel}` : opt.name;
      const g = this._leafSegment({
        start: seg.start,
        end: seg.end,
        inner: band.inner,
        outer: band.outer,
        caption,
        img: opt.img,
        unavailable: !opt.available
      });

      g.addEventListener("pointerenter", (ev) => {
        this._clearCollapse();
        this.showTooltip(opt.tooltip || { title: opt.name }, g, ev);
      });
      g.addEventListener("pointermove", (ev) => this._positionTooltip(ev));
      g.addEventListener("pointerleave", (ev) => {
        this.hideTooltip();
        const keep = this.state.section === "action" ? "action" : this.state.section;
        if (!this._relatedTargetInHud(ev)) this._scheduleCollapse(keep);
      });
      g.addEventListener("pointerdown", async (ev) => {
        ev.stopPropagation();
        await this._onLeafClick(opt);
      });

      group.appendChild(g);
    });

    this.svg.appendChild(group);
  }

  _drawChecksMenu() {
    const entries = getChecksMenuOptions(this.actor);
    const group = this._ringGroup("checks-menu");
    const main = mainSectionById("checks");
    const segs = textSegments(
      entries.map(entry => entry.name),
      main,
      RINGS.actionInner,
      RINGS.actionOuter
    );
    this._layout = {
      ...(this._layout || {}),
      checksMenu: entries,
      checksMenuSegs: segs
    };

    entries.forEach((opt, i) => {
      const seg = segs[i];
      const isBranch = opt.kind === "checks-branch";
      const g = this._leafSegment({
        start: seg.start,
        end: seg.end,
        inner: RINGS.actionInner,
        outer: RINGS.actionOuter,
        caption: opt.name,
        img: opt.img,
        active: isBranch && this.state.checksBranch === opt.branch
      });

      g.addEventListener("pointerenter", (ev) => {
        if (this._pointerRadius(ev) < RINGS.actionInner) return;
        this._clearCollapse();
        if (isBranch) {
          if (this.state.checksBranch === opt.branch) {
            this.showTooltip(opt.tooltip, g, ev);
            return;
          }
          this.state.checksBranch = opt.branch;
          this._draw();
          this.showTooltip(opt.tooltip, g, ev);
          return;
        }
        if (this.state.checksBranch) {
          this.state.checksBranch = null;
          this._draw();
        }
        this.showTooltip(opt.tooltip, g, ev);
      });
      g.addEventListener("pointermove", (ev) => this._positionTooltip(ev));
      g.addEventListener("pointerleave", (ev) => {
        this.hideTooltip();
        if (!this._relatedTargetInHud(ev)) this._scheduleCollapse("checks");
      });
      g.addEventListener("pointerdown", async (ev) => {
        ev.stopPropagation();
        if (isBranch) return;
        await this._onLeafClick(opt);
      });

      group.appendChild(g);
    });

    this.svg.appendChild(group);
  }

  _drawSavingThrowRing() {
    this._drawChecksLeafRing(getSavingThrowOptions(this.actor), "saves");
  }

  _drawSkillRing() {
    const options = getSkillOptions(this.actor);
    const splitAt = Math.ceil(options.length / 2);
    this._drawChecksLeafRing(options.slice(splitAt), "skills", "nest1");
    this._drawChecksLeafRing(options.slice(0, splitAt), "skills-outer", "nest2");
  }

  _drawToolRing() {
    this._drawChecksLeafRing(getToolOptions(this.actor), "tools");
  }

  _drawChecksLeafRing(options, branch, ring = "nest1") {
    const entries = this._layout?.checksMenu ?? getChecksMenuOptions(this.actor);
    const segsLayout = this._layout?.checksMenuSegs ?? [];
    const parentBranch = branch === "skills-outer" ? "skills" : branch;
    const parentIdx = entries.findIndex(entry => entry.kind === "checks-branch" && entry.branch === parentBranch);
    const parent = parentIdx >= 0 && segsLayout[parentIdx] ? segsLayout[parentIdx] : mainSectionById("checks");
    const inner = ring === "nest2" ? RINGS.nest2Inner : RINGS.nest1Inner;
    const outer = ring === "nest2" ? RINGS.nest2Outer : RINGS.nest1Outer;
    const group = this._ringGroup(branch);
    const segs = textSegments(
      options.map(opt => opt.name),
      parent,
      inner,
      outer
    );

    options.forEach((opt, i) => {
      const seg = segs[i];
      const g = this._leafSegment({
        start: seg.start,
        end: seg.end,
        inner,
        outer,
        caption: opt.name,
        img: opt.img,
        proficiency: opt.proficiency
      });

      g.addEventListener("pointerenter", (ev) => {
        this._clearCollapse();
        this.showTooltip(opt.tooltip, g, ev);
      });
      g.addEventListener("pointermove", (ev) => this._positionTooltip(ev));
      g.addEventListener("pointerleave", (ev) => {
        this.hideTooltip();
        if (!this._relatedTargetInHud(ev)) this._scheduleCollapse("ability");
      });
      g.addEventListener("pointerdown", async (ev) => {
        ev.stopPropagation();
        await this._onLeafClick(opt);
      });

      group.appendChild(g);
    });

    this.svg.appendChild(group);
  }

  _drawUseItemRing() {
    const onBonus = this.state.section === "bonus";
    const items = layoutUseItemEntries(
      getUsableInventoryItems(this.actor, onBonus ? "bonus" : "action")
    );
    const group = this._ringGroup("use-items");
    const parent = onBonus
      ? (this._layout?.useItemSeg ?? mainSectionById("bonus"))
      : this._parentSeg("useItem");
    const inner = onBonus ? RINGS.flatNestInner : RINGS.nest1Inner;
    const outer = onBonus ? RINGS.flatNestOuter : RINGS.nest1Outer;

    if (!items.length) {
      this._emptyLabel(group, t("Empty.NoUsableItems"), (inner + outer) / 2);
      this.svg.appendChild(group);
      return;
    }

    const segs = textSegments(items.map(item => item.name), parent, inner, outer);
    if (this._layout) {
      this._layout.useItemEntries = items;
      this._layout.useItemSegs = segs;
    }
    items.forEach((opt, i) => {
      const seg = segs[i];
      const isGroup = opt.kind === "use-item-group";
      const g = this._leafSegment({
        start: seg.start,
        end: seg.end,
        inner,
        outer,
        caption: opt.name,
        img: opt.img,
        itemArt: !isGroup,
        unavailable: !opt.available,
        active: isGroup && opt.groupId === this.state.useItemGroup
      });

      g.addEventListener("pointerenter", (ev) => {
        this._clearCollapse();
        if (isGroup) {
          if (this.state.useItemGroup !== opt.groupId) {
            this.state.useItemGroup = opt.groupId;
            this._draw();
          }
        } else if (this.state.useItemGroup) {
          this.state.useItemGroup = null;
          this._draw();
        }
        this.showTooltip(opt.tooltip, g, ev);
      });
      g.addEventListener("pointermove", (ev) => this._positionTooltip(ev));
      g.addEventListener("pointerleave", (ev) => {
        this.hideTooltip();
        if (!this._relatedTargetInHud(ev)) this._scheduleCollapse("useItem");
      });
      g.addEventListener("pointerdown", async (ev) => {
        ev.stopPropagation();
        if (isGroup) return;
        await this._onLeafClick(opt);
      });

      group.appendChild(g);
    });

    this.svg.appendChild(group);
  }

  _drawUseItemGroupRing() {
    const entries = this._layout?.useItemEntries ?? [];
    const segs = this._layout?.useItemSegs ?? [];
    const index = entries.findIndex(entry =>
      entry.kind === "use-item-group" && entry.groupId === this.state.useItemGroup
    );
    const hub = index >= 0 ? entries[index] : null;
    const children = hub?.children ?? [];
    if (!hub || !children.length) {
      this.state.useItemGroup = null;
      return;
    }

    const onBonus = this.state.section === "bonus";
    const parent = segs[index] ?? (onBonus ? mainSectionById("bonus") : this._parentSeg("useItem"));
    const inner = onBonus ? RINGS.flatSpellInner : RINGS.nest2Inner;
    const outer = onBonus ? RINGS.flatSpellOuter : RINGS.nest2Outer;
    const group = this._ringGroup("use-item-group");
    const childSegs = textSegments(children.map(opt => opt.name), parent, inner, outer);

    children.forEach((opt, i) => {
      const seg = childSegs[i];
      const g = this._leafSegment({
        start: seg.start,
        end: seg.end,
        inner,
        outer,
        caption: opt.name,
        img: opt.img,
        itemArt: true,
        unavailable: !opt.available
      });

      g.addEventListener("pointerenter", (ev) => {
        this._clearCollapse();
        this.showTooltip(opt.tooltip, g, ev);
      });
      g.addEventListener("pointermove", (ev) => this._positionTooltip(ev));
      g.addEventListener("pointerleave", (ev) => {
        this.hideTooltip();
        if (!this._relatedTargetInHud(ev)) this._scheduleCollapse("useItem");
      });
      g.addEventListener("pointerdown", async (ev) => {
        ev.stopPropagation();
        await this._onLeafClick(opt);
      });

      group.appendChild(g);
    });

    this.svg.appendChild(group);
  }

  /**
   * Resolve the Action-ring segment for a nest hub (cast / useItem) or weapon entry id.
   * @param {"cast"|"useItem"|string} kindOrId
   */
  _parentSeg(kindOrId) {
    const fallback = mainSectionById("action");
    const entries = this._layout?.actionEntries ?? [];
    const segs = this._layout?.actionSegs ?? [];
    const idx = entries.findIndex(e => e.kind === kindOrId || e.id === kindOrId);
    if (idx >= 0 && segs[idx]) return segs[idx];
    return { start: fallback.start, end: fallback.end };
  }

  _parentSegByEntryId(entryId) {
    return this._parentSeg(entryId);
  }

  _drawSpellLevelRing() {
    // Partial arc anchored on Cast Spell - section count = available levels only.
    const economy = this.state.spellEconomy || "action";
    const { levels, empty } = getSpellLevels(this.actor, economy);
    const group = this._ringGroup("levels");
    const parent = this._layout?.castSeg ?? this._parentSeg("cast");
    const band = this._castLevelBand();
    if (this._layout) this._layout.levelDepth = (this._layout.castDepth ?? 2) + 1;

    if (empty) {
      this._emptyLabel(group, t("Empty.NoSpellLevels"), (band.inner + band.outer) / 2);
      this.svg.appendChild(group);
      return;
    }

    const segs = textSegments(
      levels.map(levelInfo => [levelInfo.label, levelInfo.slots].filter(Boolean).sort((a, b) => b.length - a.length)[0] || ""),
      parent,
      band.inner,
      band.outer
    );
    if (this._layout) {
      this._layout.levelSegs = segs;
      this._layout.levelInfos = levels;
    }

    levels.forEach((levelInfo, i) => {
      const seg = segs[i];
      const g = this._leafSegment({
        start: seg.start,
        end: seg.end,
        inner: band.inner,
        outer: band.outer,
        label: levelInfo.label,
        caption: levelInfo.slots || undefined,
        img: spellLevelIcon(levelInfo.level),
        unavailable: false,
        active: this.state.spellLevel === levelInfo.level
      });

      g.addEventListener("pointerenter", (ev) => {
        this._clearCollapse();
        this.state.spellLevel = levelInfo.level;
        this._draw();
        const description = [t("SpellLevels.PickHint", { label: levelInfo.label }), levelInfo.slotHint]
          .filter(Boolean)
          .join(" ");
        this.showTooltip({
          title: levelInfo.slots ? `${levelInfo.label} � ${levelInfo.slots}` : levelInfo.label,
          description
        }, g, ev);
      });
      g.addEventListener("pointerleave", (ev) => {
        if (!this._relatedTargetInHud(ev)) this._scheduleCollapse("cast");
      });

      group.appendChild(g);
    });

    this.svg.appendChild(group);
  }

  _castLevelBand() {
    if (this.state.section === "bonus" || this.state.section === "reaction") {
      return { inner: RINGS.flatNestInner, outer: RINGS.flatNestOuter };
    }
    return this._band((this._layout?.castDepth ?? 2) + 1);
  }

  _castSpellBand() {
    if (this.state.section === "bonus" || this.state.section === "reaction") {
      return { inner: RINGS.flatSpellInner, outer: RINGS.flatSpellOuter };
    }
    return this._band((this._layout?.levelDepth ?? 3) + 1);
  }

  _drawSpellRing(level) {
    const economy = this.state.spellEconomy || "action";
    const { levels } = getSpellLevels(this.actor, economy);
    const levelInfo = levels.find(l => l.level === level);
    const spells = levelInfo?.spells ?? [];
    const group = this._ringGroup("spells");

    // Anchor on the hovered level segment when available
    let parent = this._parentSeg("cast");
    const layoutLevels = this._layout?.levelInfos ?? [];
    const layoutSegs = this._layout?.levelSegs ?? [];
    const li = layoutLevels.findIndex(l => l.level === level);
    if (li >= 0 && layoutSegs[li]) parent = layoutSegs[li];

    const spellBand = this._castSpellBand();

    if (!spells.length) {
      this._emptyLabel(group, t("Empty.NoSpellsAtLevel"), (spellBand.inner + spellBand.outer) / 2);
      this.svg.appendChild(group);
      return;
    }

    const segs = textSegments(spells.map(spell => spell.name), parent, spellBand.inner, spellBand.outer);
    spells.forEach((spell, i) => {
      const seg = segs[i];
      const g = this._leafSegment({
        start: seg.start,
        end: seg.end,
        inner: spellBand.inner,
        outer: spellBand.outer,
        caption: spell.name,
        img: spell.img,
        itemArt: true,
        unavailable: !spell.available
      });

      g.addEventListener("pointerenter", (ev) => {
        this._clearCollapse();
        this.showTooltip(spell.tooltip, g, ev);
      });
      g.addEventListener("pointermove", (ev) => this._positionTooltip(ev));
      g.addEventListener("pointerleave", (ev) => {
        this.hideTooltip();
        if (!this._relatedTargetInHud(ev)) this._scheduleCollapse("level");
      });
      g.addEventListener("pointerdown", async (ev) => {
        ev.stopPropagation();
        await this._onLeafClick(spell);
      });

      group.appendChild(g);
    });

    this.svg.appendChild(group);
  }

  /**
   * Bonus Action / Reaction ring: Cast Spell, Use Item, class features, and other activities.
   * Bonus-action consumables open from Use Item. Spells stay inside Cast Spell.
   * Multi-mode features nest the same way as on Action.
   * @param {"bonus"|"reaction"} activation
   */
  _drawEconomyRing(activation) {
    const entries = buildEconomyRingEntries(this.actor, activation);
    const group = this._ringGroup(activation);
    const main = mainSectionById(activation === "bonus" ? "bonus" : "reaction");

    if (!entries.length) {
      const msg = activation === "bonus" ? t("Empty.NoBonusActions") : t("Empty.NoReactions");
      this._emptyLabel(group, msg, (RINGS.flatInner + RINGS.flatOuter) / 2);
      this.svg.appendChild(group);
      return;
    }

    const segs = textSegments(
      entries.map(wedgeCaption),
      main,
      RINGS.flatInner,
      RINGS.flatOuter
    );
    this._layout = {
      ...(this._layout || {}),
      economyEntries: entries,
      economySegs: segs,
      economyActivation: activation,
      featureDepth: 1
    };

    entries.forEach((opt, i) => {
      const seg = segs[i];
      const isFeatureNest = opt.kind === "feature" && opt.hasNest;
      const isCast = opt.kind === "cast";
      const isUseItem = opt.kind === "useItem";
      const isOpportunity = opt.kind === "opportunity";
      if (isOpportunity) this._layout.opportunitySeg = seg;
      if (isUseItem) this._layout.useItemSeg = seg;
      if (isCast) {
        this._layout.castSeg = seg;
        this._layout.castDepth = 1;
      }
      const caption = opt.usesLabel ? `${opt.name} � ${opt.usesLabel}` : opt.name;
      const g = this._leafSegment({
        start: seg.start,
        end: seg.end,
        inner: RINGS.flatInner,
        outer: RINGS.flatOuter,
        caption,
        img: opt.img,
        unavailable: opt.available === false,
        active: (isFeatureNest && opt.id === this.state.featureNestId)
          || (isCast && this.state.castSpell)
          || (isUseItem && this.state.useItem)
          || (isOpportunity && this.state.opportunityOpen)
      });

      g.addEventListener("pointerenter", (ev) => {
        this._clearCollapse();
        if (isCast) {
          const economy = opt.economy || activation;
          const changed = !this.state.castSpell
            || this.state.spellEconomy !== economy
            || this.state.featureNestId
            || this.state.opportunityOpen
            || this.state.useItem;
          this.state.featureNestId = null;
          this.state.opportunityOpen = false;
          this.state.weaponNestId = null;
          this.state.useItem = false;
          this.state.castSpell = true;
          this.state.spellEconomy = economy;
          if (changed) this.state.spellLevel = null;
          if (changed) this._draw();
        } else if (isUseItem) {
          const changed = !this.state.useItem
            || this.state.castSpell
            || this.state.featureNestId
            || this.state.opportunityOpen;
          this.state.featureNestId = null;
          this.state.castSpell = false;
          this.state.spellLevel = null;
          this.state.opportunityOpen = false;
          this.state.weaponNestId = null;
          this.state.useItem = true;
          if (changed) this._draw();
        } else if (isOpportunity) {
          const changed = !this.state.opportunityOpen || this.state.castSpell || this.state.featureNestId || this.state.useItem;
          this.state.featureNestId = null;
          this.state.castSpell = false;
          this.state.spellLevel = null;
          this.state.useItem = false;
          this.state.opportunityOpen = true;
          if (changed) this.state.weaponNestId = null;
          if (changed) this._draw();
        } else if (isFeatureNest) {
          const changed = this.state.featureNestId !== opt.id || this.state.castSpell || this.state.opportunityOpen || this.state.useItem;
          this.state.castSpell = false;
          this.state.spellLevel = null;
          this.state.opportunityOpen = false;
          this.state.weaponNestId = null;
          this.state.useItem = false;
          this.state.featureNestId = opt.id;
          if (changed) this._draw();
        } else if (this.state.featureNestId || this.state.castSpell || this.state.opportunityOpen || this.state.useItem) {
          this.state.featureNestId = null;
          this.state.castSpell = false;
          this.state.spellLevel = null;
          this.state.opportunityOpen = false;
          this.state.weaponNestId = null;
          this.state.useItem = false;
          this._draw();
        }
        const tip = this._itemTooltip(opt);
        if (tip) this.showTooltip(tip, g, ev);
        else this.hideTooltip();
      });
      g.addEventListener("pointerleave", (ev) => {
        this.hideTooltip();
        if (!this._relatedTargetInHud(ev)) this._scheduleCollapse(activation);
      });
      g.addEventListener("pointerdown", async (ev) => {
        ev.stopPropagation();
        if (isFeatureNest || isCast || isOpportunity || isUseItem) return;
        await this._onLeafClick(opt);
      });

      group.appendChild(g);
    });

    this.svg.appendChild(group);
  }

  /**
   * @param {object} cfg
   */
  _leafSegment(cfg) {
    const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    g.classList.add("tch-segment");
    if (cfg.unavailable) g.classList.add("tch-segment--unavailable");
    if (cfg.active) g.classList.add("tch-segment--active");
    if (cfg.proficiency === "proficient") g.classList.add("tch-segment--proficient");
    if (cfg.proficiency === "expertise") g.classList.add("tch-segment--expertise");
    if (cfg.itemArt) g.classList.add("tch-segment--item-art");
    if (cfg.itemArt && cfg.img) applyIconPalette(g, cfg.img);

    const d = sectionWedgePath(CX, CY, cfg.inner, cfg.outer, cfg.start, cfg.end);
    const midR = (cfg.inner + cfg.outer) / 2;
    const anchor = sectionAnchor(CX, CY, midR, cfg.start, cfg.end);

    // Layer: clipped art  translucent economy fill  labels/captions
    if (cfg.img) {
      g.classList.add("tch-segment--has-art");
      const art = appendWedgeArt(g, {
        d,
        img: cfg.img,
        inner: cfg.inner,
        outer: cfg.outer,
        start: cfg.start,
        end: cfg.end,
        cx: CX,
        cy: CY,
        clipId: nextClipId("tch-leaf")
      });
      if (art) {
        art.addEventListener("error", () => {
          art.remove();
          g.classList.remove("tch-segment--has-art");
          if (!cfg.label && cfg.caption) {
            const laid = wedgeTextLayout({
              start: cfg.start,
              end: cfg.end,
              inner: cfg.inner,
              outer: cfg.outer,
              text: cfg.caption,
              cx: CX,
              cy: CY
            });
            appendWedgeText(g, "tch-segment__label", laid, anchor, 0);
          }
        });
      }
    }

    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.classList.add("tch-segment__fill");
    path.setAttribute("d", d);
    g.appendChild(path);

    if (cfg.label) {
      const laid = wedgeTextLayout({
        start: cfg.start,
        end: cfg.end,
        inner: cfg.inner,
        outer: cfg.outer,
        text: cfg.label,
        cx: CX,
        cy: CY
      });
      appendWedgeText(g, "tch-segment__label", laid, anchor, cfg.caption ? -laid.lineH * 0.45 : 0);
    }

    if (cfg.caption) {
      const laid = wedgeTextLayout({
        start: cfg.start,
        end: cfg.end,
        inner: cfg.inner,
        outer: cfg.outer,
        text: cfg.caption,
        cx: CX,
        cy: CY
      });
      appendWedgeText(
        g,
        cfg.label ? "tch-segment__caption" : "tch-segment__label",
        laid,
        anchor,
        cfg.label ? laid.lineH * 0.45 : 0
      );
    }

    return g;
  }

  /**
   * @param {string} name
   * @param {"action"|"checks"|"bonus"|"reaction"|null} [economy]
   */
  _ringGroup(name, economy = null) {
    const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    g.classList.add("tch-ring", "tch-ring--visible");
    g.dataset.ring = name;
    const eco = economy || this.state.section;
    if (eco) {
      g.classList.add(`tch-economy--${eco}`);
      g.dataset.economy = eco;
    }
    return g;
  }

  /**
   * Empty radial copy, on the blue plate with a white border.
   * The plate is sized after the caller inserts the group.
   * @param {SVGGElement} group
   * @param {string} message
   * @param {number} r
   */
  _emptyLabel(group, message, r) {
    const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
    text.classList.add("tch-ring-empty", "tch-ring-empty--highlight");
    // Place empty copy on the top of the ring
    const anchor = wedgeAnchor(CX, CY, r, -20, 20);
    text.setAttribute("x", String(anchor.x));
    text.setAttribute("y", String(anchor.y));
    text.textContent = message;
    const wrap = document.createElementNS("http://www.w3.org/2000/svg", "g");
    wrap.classList.add("tch-ring-empty-highlight");
    const plate = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    plate.classList.add("tch-ring-empty__plate");
    plate.setAttribute("rx", "7");
    plate.setAttribute("ry", "7");
    wrap.append(plate, text);
    group.appendChild(wrap);
    queueMicrotask(() => this._fitEmptyPlate(wrap));
  }

  /**
   * Size the blue plate to the label once it is in the document.
   * @param {SVGGElement|null} wrap
   */
  _fitEmptyPlate(wrap) {
    const text = wrap?.querySelector(".tch-ring-empty");
    const plate = wrap?.querySelector(".tch-ring-empty__plate");
    if (!text || !plate) return;
    const padX = 12;
    const padY = 7;
    let box = null;
    try { box = text.getBBox(); } catch { box = null; }
    if (!box?.width) {
      const x = Number(text.getAttribute("x"));
      const y = Number(text.getAttribute("y"));
      const width = Math.ceil(String(text.textContent ?? "").length * 7.6) + padX * 2;
      const height = 28;
      plate.setAttribute("x", String(x - width / 2));
      plate.setAttribute("y", String(y - height / 2));
      plate.setAttribute("width", String(width));
      plate.setAttribute("height", String(height));
      return;
    }
    plate.setAttribute("x", String(box.x - padX));
    plate.setAttribute("y", String(box.y - padY));
    plate.setAttribute("width", String(box.width + padX * 2));
    plate.setAttribute("height", String(box.height + padY * 2));
  }

  async _onLeafClick(option) {
    if (game.paused) {
      this.close();
      return;
    }
    if (this.state.readyOpen) {
      const root = this.root;
      if (root) root.hidden = true;
      try {
        if (await readyHudOption(option, this.actor, this.tokenDoc) && !this.keepOpen && this.root) this.close();
      } finally {
        if (this.root === root && root) root.hidden = false;
      }
      return;
    }
    const result = await resolveHudOption(option, { actor: this.actor });
    if (result.closed && !this.keepOpen) this.close();
    else if (this.root) this._draw();
  }

  showTooltip(data, segment, event) {
    if (!this.tooltipEl || !data) return;
    // Every tooltip source passes through the same plain-text conversion.
    data = Object.fromEntries(["title", "description", "targets", "range", "duration", "damage"]
      .map(key => [key, tooltipText(data[key])]));
    const rows = [];
    if (data.description) {
      rows.push(`<p class="tch-tooltip__desc">${escapeHtml(data.description)}</p>`);
    }
    const fields = [
      ["Targets", data.targets],
      ["Range", data.range],
      ["Duration", data.duration],
      ["Damage", data.damage]
    ];
    for (const [key, value] of fields) {
      if (value == null || value === "") continue;
      rows.push(`
        <div class="tch-tooltip__row">
          <span class="tch-tooltip__key">${escapeHtml(t(`Tooltip.${key}`))}</span>
          <span class="tch-tooltip__value">${escapeHtml(String(value))}</span>
        </div>
      `);
    }
    this.tooltipEl.innerHTML = `
      <p class="tch-tooltip__title">${escapeHtml(data.title || "")}</p>
      ${rows.join("")}
    `;
    this.tooltipEl.hidden = false;
    if (segment && segment === this.endTurnButton) this._positionEndTurnTooltip();
    else if (event) this._positionTooltip(event);
    else {
      this.tooltipEl.style.left = "50%";
      this.tooltipEl.style.top = "12%";
      this.tooltipEl.style.transform = "translateX(-50%)";
    }
  }

  _positionEndTurnTooltip() {
    const tooltip = this.tooltipEl;
    const radius = contentOuterRadius(this.state, RINGS);
    const maxX = window.innerWidth - tooltip.offsetWidth - VIEWPORT_MARGIN;
    const maxY = window.innerHeight - tooltip.offsetHeight - VIEWPORT_MARGIN;
    const x = this.position.x - tooltip.offsetWidth / 2;
    const y = this.position.y - radius - END_TURN_TOOLTIP_GAP - tooltip.offsetHeight;
    tooltip.style.transform = "none";
    tooltip.style.left = `${Math.max(VIEWPORT_MARGIN, Math.min(x, maxX))}px`;
    tooltip.style.top = `${Math.max(VIEWPORT_MARGIN, Math.min(y, maxY))}px`;
  }

  _positionTooltip(event) {
    if (!this.tooltipEl || this.tooltipEl.hidden) return;
    const pad = 16;
    const x = Math.min(window.innerWidth - 300, event.clientX + pad);
    const y = Math.min(window.innerHeight - 40, event.clientY + pad);
    this.tooltipEl.style.transform = "none";
    this.tooltipEl.style.left = `${Math.max(8, x)}px`;
    this.tooltipEl.style.top = `${Math.max(8, y)}px`;
  }

  hideTooltip() {
    if (this._redrawing) return;
    if (!this.tooltipEl) return;
    this.tooltipEl.hidden = true;
    this.tooltipEl.innerHTML = "";
  }

  _relatedTargetInHud(ev) {
    const related = ev.relatedTarget;
    return !!(related && this.svg?.contains(related));
  }

  _clearCollapse() {
    if (this.state.collapseTimer) {
      clearTimeout(this.state.collapseTimer);
      this.state.collapseTimer = null;
    }
  }

  /**
   * Collapse nested rings toward main. `keep` limits how far we collapse.
   * @param {null|"action"|"cast"|"level"|"useItem"|"containers"|"weapon"|"useAbility"|"feature"|"checks"|"ability"} keep
   */
  _scheduleCollapse(keep) {
    this._clearCollapse();
    this.state.collapseTimer = setTimeout(() => {
      this.state.collapseTimer = null;
      if (keep === "level" || keep === "useAbility" || keep === "ability" || keep === "containers") {
        return;
      }
      if (keep === "weapon") {
        this.state.useAbility = false;
      } else if (keep === "attack") {
        this.state.weaponNestId = null;
        this.state.castSpell = false;
        this.state.spellLevel = null;
        this.state.useAbility = false;
      } else if (keep === "ready") {
        this.state.attackOpen = false;
        this.state.abilitiesOpen = false;
        this.state.castSpell = false;
        this.state.spellLevel = null;
        this.state.weaponNestId = null;
        this.state.featureNestId = null;
        this.state.useAbility = false;
      } else if (keep === "abilities" || keep === "other") {
        this.state.featureNestId = null;
      } else if (keep === "containers") {
        this.state.activeContainer = null;
        this.state.activeContainerCategory = null;
      } else if (keep === "legendary") {
        return;
      } else if (keep === "checks") {
        this.state.checksBranch = null;
      } else if (keep === "bonus" || keep === "reaction") {
        this.state.featureNestId = null;
        this.state.castSpell = false;
        this.state.spellLevel = null;
        this.state.spellEconomy = "action";
        this.state.opportunityOpen = false;
        this.state.weaponNestId = null;
        this.state.useItem = false;
        this.state.useItemGroup = null;
      } else if (keep === "cast") {
        this.state.spellLevel = null;
      } else if (keep === "useItem") {
        this.state.useItemGroup = null;
        this.state.castSpell = false;
        this.state.spellLevel = null;
        this.state.weaponNestId = null;
        this.state.useAbility = false;
        this.state.featureNestId = null;
      } else if (keep === "action") {
        this._resetActionNests();
      } else {
        this.state.section = null;
        this._resetActionNests();
        this._resetChecksNests();
      }
      this.hideTooltip();
      this._draw();
    }, COLLAPSE_DELAY_MS);
  }
}

function usesSheetIcon(kind) {
  return kind === "weapon"
    || kind === "weapon-attack"
    || kind === "weapon-ability"
    || kind === "war-caster-spell"
    || kind === "inventory";
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
