/**
 * Generator for Adobe Camera Raw / Lightroom Classic `.xmp` presets
 * containing `crs:PointColors` entries for standalone export.
 */

import { HARMONY_LABELS, type BridgeOutputPayload } from "../types/contract";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function generateCompactUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().replace(/-/g, "").toUpperCase();
  }
  let out = "";
  for (let i = 0; i < 32; i++) {
    out += Math.floor(Math.random() * 16).toString(16).toUpperCase();
  }
  return out;
}

/** Strict XML NCName local-part pattern (no colon/spaces/quotes) for `crs:<key>` attributes. */
const XML_ATTR_NAME_RE = /^[A-Za-z_][A-Za-z0-9._-]*$/;

function appendNumericCrsAttrs(
  target: string[],
  record: Record<string, unknown> | undefined
): void {
  if (!record) return;
  for (const [key, value] of Object.entries(record)) {
    if (!XML_ATTR_NAME_RE.test(key)) continue;
    if (typeof value === "number" && Number.isFinite(value)) {
      target.push(`    crs:${key}="${Math.round(value)}"`);
    }
  }
}

/**
 * Produce a well-formed Lightroom Classic / ACR `.xmp` preset document
 * encoding `crs:PointColors` or `crs:HueAdjustment*` Color Mixer attributes.
 */
export function generateXmpPreset(
  payload: BridgeOutputPayload,
  presetName?: string
): string {
  const label = HARMONY_LABELS[payload.harmony] ?? payload.harmony;
  const safeStrength = Number.isFinite(payload.strength)
    ? Math.max(0, Math.min(1, payload.strength))
    : 0;
  const pct = Math.round(safeStrength * 100);
  const name = escapeXml(
    presetName?.trim() || `ColorCode - ${label} (${pct}%)`
  );
  const uuid = generateCompactUuid();

  const isMixerTarget = payload.applyTarget === "color_mixer";
  const mixerAttrs: string[] = [];
  if (isMixerTarget && payload.colorMixer) {
    appendNumericCrsAttrs(mixerAttrs, payload.colorMixer as Record<string, unknown>);
  }
  appendNumericCrsAttrs(mixerAttrs, payload.colorGrading as Record<string, unknown>);

  let pointColorsBlock = "";
  if (!isMixerTarget) {
    if (payload.pointColors.length > 0) {
      const itemsXml = payload.pointColors
        .map((entry) => `     <rdf:li>${escapeXml(entry)}</rdf:li>`)
        .join("\n");
      pointColorsBlock = `   <crs:PointColors>\n    <rdf:Seq>\n${itemsXml}\n    </rdf:Seq>\n   </crs:PointColors>`;
    } else {
      pointColorsBlock = `   <crs:PointColors>\n    <rdf:Seq/>\n   </crs:PointColors>`;
    }
  }

  const lines = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="Adobe XMP Core 7.0-c000">`,
    ` <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">`,
    `  <rdf:Description rdf:about=""`,
    `    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"`,
    `    crs:PresetType="Normal"`,
    `    crs:Cluster=""`,
    `    crs:UUID="${uuid}"`,
    `    crs:SupportsAmount="False"`,
    `    crs:SupportsColor="True"`,
    `    crs:SupportsMonochrome="False"`,
    `    crs:SupportsHighDynamicRange="True"`,
    `    crs:SupportsNormalDynamicRange="True"`,
    `    crs:SupportsSceneReferred="True"`,
    `    crs:SupportsOutputReferred="True"`,
    `    crs:RequiresRGBTables="False"`,
    `    crs:CameraModelRestriction=""`,
    `    crs:Copyright=""`,
    `    crs:ContactInfo=""`,
    `    crs:Version="16.0"`,
    `    crs:ProcessVersion="15.4"${mixerAttrs.length > 0 ? "" : ">"}`,
  ];
  if (mixerAttrs.length > 0) {
    mixerAttrs.forEach((attr, idx) => {
      lines.push(idx === mixerAttrs.length - 1 ? `${attr}>` : attr);
    });
  }
  lines.push(
    `   <crs:Name>`,
    `    <rdf:Alt>`,
    `     <rdf:li xml:lang="x-default">${name}</rdf:li>`,
    `    </rdf:Alt>`,
    `   </crs:Name>`,
    `   <crs:ShortName>`,
    `    <rdf:Alt>`,
    `     <rdf:li xml:lang="x-default">${name}</rdf:li>`,
    `    </rdf:Alt>`,
    `   </crs:ShortName>`,
    `   <crs:Group>`,
    `    <rdf:Alt>`,
    `     <rdf:li xml:lang="x-default">ColorCode</rdf:li>`,
    `    </rdf:Alt>`,
    `   </crs:Group>`,
  );
  if (pointColorsBlock) {
    lines.push(pointColorsBlock);
  }
  lines.push(
    `  </rdf:Description>`,
    ` </rdf:RDF>`,
    `</x:xmpmeta>`,
  );
  return lines.join("\n");
}
