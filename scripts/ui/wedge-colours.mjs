import { MODULE_ID } from "../data/actor-options.mjs";

const MAIN_WEDGE_COLOURS = {
  action: { key: "actionColour", default: "#a85c28" },
  bonus: { key: "bonusActionColour", default: "#24766c" },
  reaction: { key: "reactionColour", default: "#38609e" },
  checks: { key: "checksColour", default: "#56687c" }
};

export function registerMainWedgeColours(onChange) {
  for (const setting of Object.values(MAIN_WEDGE_COLOURS)) {
    game.settings.register(MODULE_ID, setting.key, {
      name: `TINHEADS_COMBAT_HUD.Settings.${setting.key}`,
      hint: "TINHEADS_COMBAT_HUD.Settings.WedgeColourHint",
      scope: "user",
      config: true,
      type: new foundry.data.fields.ColorField({ nullable: false, blank: false }),
      default: setting.default,
      onChange
    });
  }
}

export function applyWedgeColours(root) {
  for (const [section, setting] of Object.entries(MAIN_WEDGE_COLOURS)) {
    const value = game.settings?.get(MODULE_ID, setting.key);
    const colour = String(value?.css ?? value ?? "").trim().toLowerCase();
    const custom = /^#[0-9a-f]{6}$/.test(colour) && colour !== setting.default;
    const darker = `color-mix(in srgb, ${colour} 88%, black)`;
    const lighter = `color-mix(in srgb, ${colour} 84%, white)`;
    const palette = {
      "custom-colour": colour,
      art: translucent(colour, 76),
      "art-hot": translucent(colour, 92),
      nest: translucent(darker, 78),
      "nest-hot": translucent(lighter, 90),
      "nest-art": translucent(darker, 62),
      "nest-art-hot": translucent(lighter, 78),
      stroke: `color-mix(in srgb, ${colour} 55%, white)`,
      "stroke-hot": `color-mix(in srgb, ${colour} 35%, white)`
    };
    for (const [shade, paint] of Object.entries(palette)) {
      const property = `--tch-${section}-${shade}`;
      if (custom) root.style.setProperty(property, paint);
      else root.style.removeProperty(property);
    }
  }
}

function translucent(colour, opacity) {
  return `color-mix(in srgb, ${colour} ${opacity}%, transparent)`;
}

