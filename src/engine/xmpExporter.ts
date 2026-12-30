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

/**
 * Produce a well-formed Lightroom Classic / ACR `.xmp` preset document
 * encoding `crs:PointColors` or `crs:HueAdjustment*` Color Mixer attributes.
 */
export function generateXmpPreset(
  payload: BridgeOutputPayload,
  presetName?: string
): string {
  const label = HARMONY_LABELS[payload.harmony] ?? payload.harmony;
  const pct = Math.round(payload.strength * 100);
  const name = escapeXml(
    presetName?.trim() || `ColorCode - ${label} (${pct}%)`
  );
  const uuid = generateCompactUuid();

  const isMixer =
    payload.applyTarget === "color_mixer" && payload.colorMixer !== undefined;
  const mixerAttrs: string[] = [];
  if (isMixer && payload.colorMixer) {
    for (const [key, value] of Object.entries(payload.colorMixer)) {
      if (typeof value === "number" && Number.isFinite(value)) {
        mixerAttrs.push(
          `    crs:${escapeXml(key)}="${Math.round(value)}"`
        );
      }
    }
  }
  if (payload.colorGrading) {
    for (const [key, value] of Object.entries(payload.colorGrading)) {
      if (typeof value === "number" && Number.isFinite(value)) {
        mixerAttrs.push(
          `    crs:${escapeXml(key)}="${Math.round(value)}"`
        );
      }
    }
  }

  const itemsXml =
    !isMixer && payload.pointColors.length > 0
      ? payload.pointColors
          .map((entry) => `     <rdf:li>${escapeXml(entry)}</rdf:li>`)
          .join("\n")
      : "";

  const pointColorsBlock =
    !isMixer && payload.pointColors.length > 0
      ? `   <crs:PointColors>\n    <rdf:Seq>\n${itemsXml}\n    </rdf:Seq>\n   </crs:PointColors>`
      : isMixer
        ? ""
        : `   <crs:PointColors>\n    <rdf:Seq/>\n   </crs:PointColors>`;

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
