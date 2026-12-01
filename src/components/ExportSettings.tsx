import { FolderOpen, PanelRightClose } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { getEntitlements } from "../lib/entitlements";
import { estimateSize, formatBytes, formatDuration } from "../lib/format";
import { DURATION_PRESETS, type Settings } from "../state/useSettings";
import { Button, Field, Segmented, Slider, Switch, Tooltip } from "./ui";
import "./ExportSettings.css";

interface Props {
  settings: Settings;
  update: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
  maxCrossfade: number;
  shortestTrack: { name: string; duration: number } | null;
  fileName: string;
  onFileName: (v: string) => void;
  onChooseFolder: () => void;
  folderMissing: boolean;
  disabled: boolean;
  onDurationValidity: (valid: boolean) => void;
  onCollapse: () => void;
  range: { from: number; to: number } | null;
  useRange: boolean;
  onUseRange: (v: boolean) => void;
}

export const MIN_CUSTOM_MINUTES = 1;

export function ExportSettings({ settings, update, maxCrossfade, shortestTrack, fileName, onFileName, onChooseFolder, folderMissing, disabled, onDurationValidity, onCollapse, range, useRange, onUseRange }: Props) {
  const ent = getEntitlements();
  const ids = { custom: useId(), name: useId(), bitrate: useId() };
  const [customText, setCustomText] = useState(String(settings.durationMinutes));
  useEffect(() => {
    if (!settings.customDuration) setCustomText(String(settings.durationMinutes));
  }, [settings.durationMinutes, settings.customDuration]);

  const customNum = Number(customText);
  const customInvalid =
    settings.customDuration && (!Number.isFinite(customNum) || customNum < MIN_CUSTOM_MINUTES || customNum > ent.maxMixMinutes || customText.trim() === "");
  useEffect(() => onDurationValidity(!customInvalid), [customInvalid, onDurationValidity]);
  const xf = Math.min(settings.crossfade, maxCrossfade);
  const clamped = settings.crossfade > maxCrossfade;
  const size = estimateSize(range && useRange ? range.to - range.from : settings.durationMinutes * 60, settings.format, settings.mp3Bitrate, settings.wavBitDepth, settings.sampleRate);

  return (
    <section className="panel export-settings" aria-labelledby="export-settings-title">
      <div className="panel__head">
        <h2 id="export-settings-title" className="panel__title">Export Settings</h2>
        <Tooltip content="Collapse export settings">
          <Button variant="ghost" size="sm" icon={<PanelRightClose size={15} />} aria-label="Collapse export settings" onClick={onCollapse} />
        </Tooltip>
      </div>
      <div className="export-settings__body">
        <Field
          label="Render"
          tip={<>Drag on the timeline ruler (or press I and O at the playhead) to mark a range, then choose it here to export only that part.</>}
          hint={!range ? "Whole mix. Select a range on the timeline ruler to export only part of it." : undefined}
        >
          <Segmented
            label="Render area"
            value={range && useRange ? "range" : "all"}
            onChange={(v) => onUseRange(v === "range")}
            options={[
              { value: "all", label: "Whole mix", disabled },
              { value: "range", label: range ? `Range ${formatDuration(range.from)}–${formatDuration(range.to)}` : "Range", disabled: disabled || !range },
            ]}
          />
        </Field>

        <fieldset className="field" disabled={disabled}>
          <legend className="field__label">Target duration</legend>
          <div className="chips" role="radiogroup" aria-label="Target duration">
            {DURATION_PRESETS.map((m) => {
              const on = !settings.customDuration && settings.durationMinutes === m;
              return (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  className={`chip${on ? " is-active" : ""}`}
                  onClick={() => {
                    update("customDuration", false);
                    update("durationMinutes", m);
                  }}
                >
                  <span className="tnum">{m}</span>
                  <span className="chip__unit">min</span>
                </button>
              );
            })}
            <button
              type="button"
              role="radio"
              aria-checked={settings.customDuration}
              className={`chip chip--wide${settings.customDuration ? " is-active" : ""}`}
              onClick={() => update("customDuration", true)}
            >
              Custom
            </button>
          </div>
          {settings.customDuration && (
            <div className="custom-duration">
              <input
                id={ids.custom}
                className={`input input--num tnum${customInvalid ? " is-invalid" : ""}`}
                inputMode="numeric"
                value={customText}
                aria-label="Custom duration in minutes"
                aria-invalid={customInvalid}
                autoFocus
                onChange={(e) => {
                  const v = e.target.value.replace(/[^\d]/g, "").slice(0, 4);
                  setCustomText(v);
                  const n = Number(v);
                  if (v && n >= MIN_CUSTOM_MINUTES && n <= ent.maxMixMinutes) update("durationMinutes", n);
                }}
              />
              <span className="custom-duration__unit">minutes</span>
              <span className="custom-duration__echo tnum">{!customInvalid && formatDuration(customNum * 60)}</span>
            </div>
          )}
          {customInvalid && (
            <div className="field__hint is-error" role="alert">
              Enter a duration from {MIN_CUSTOM_MINUTES} to {ent.maxMixMinutes} minutes.
            </div>
          )}
        </fieldset>

        <Field
          label="Crossfade"
          tip={
            <>
              <strong>Equal-power crossfade.</strong> How long two tracks overlap at each transition, including the loop from the last track back to the first. 0 s gives hard cuts.
            </>
          }
          hint={
            clamped && shortestTrack ? (
              <>Limited to {maxCrossfade} s — half of the shortest track (“{shortestTrack.name}”, {formatDuration(shortestTrack.duration)}).</>
            ) : undefined
          }
        >
          <div className="slider-row">
            <Slider
              label="Crossfade duration"
              min={0}
              max={Math.max(1, Math.min(30, maxCrossfade))}
              value={xf}
              valueText={`${xf} seconds`}
              onChange={(v) => update("crossfade", v)}
              disabled={disabled || maxCrossfade === 0}
            />
            <output className="slider-row__value tnum">{xf} s</output>
          </div>
        </Field>

        <Field label="Format">
          <Segmented
            label="Audio format"
            value={settings.format}
            onChange={(v) => update("format", v)}
            options={[
              { value: "mp3", label: "MP3", disabled: disabled || !ent.formats.includes("mp3") },
              { value: "wav", label: "WAV", disabled: disabled || !ent.formats.includes("wav") },
            ]}
          />
        </Field>

        {settings.format === "mp3" ? (
          <Field label="MP3 bitrate" htmlFor={ids.bitrate}>
            <select id={ids.bitrate} className="input select tnum" value={settings.mp3Bitrate} disabled={disabled} onChange={(e) => update("mp3Bitrate", Number(e.target.value))}>
              {ent.mp3Bitrates.map((b) => (
                <option key={b} value={b}>
                  {b} kbps{b === 320 ? " — best" : b === 192 ? " — balanced" : b === 128 ? " — smallest" : ""}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <Field label="WAV bit depth">
            <Segmented
              label="WAV bit depth"
              value={String(settings.wavBitDepth) as "16" | "24"}
              onChange={(v) => update("wavBitDepth", Number(v) as 16 | 24)}
              options={[
                { value: "16", label: "16-bit", disabled },
                { value: "24", label: "24-bit", disabled },
              ]}
            />
          </Field>
        )}

        <div className="field">
          <div className="field__label field__label--split">
            <span id="fade-label">Final fade-out</span>
            <Switch label="Final fade-out" checked={settings.fadeOutEnabled} onChange={(v) => update("fadeOutEnabled", v)} disabled={disabled} />
          </div>
          {settings.fadeOutEnabled && (
            <div className="slider-row">
              <Slider
                label="Fade-out length"
                min={2}
                max={30}
                value={settings.fadeOutSeconds}
                valueText={`${settings.fadeOutSeconds} seconds`}
                onChange={(v) => update("fadeOutSeconds", v)}
                disabled={disabled}
              />
              <output className="slider-row__value tnum">{settings.fadeOutSeconds} s</output>
            </div>
          )}
        </div>

        <Field label="Destination folder" hint={folderMissing ? <span className="is-error">This folder no longer exists. Choose another one.</span> : undefined}>
          <div className="folder-row">
            <span className={`folder-row__path${!settings.folder ? " is-empty" : ""}`} title={settings.folder ?? undefined}>
              {settings.folder ?? "No folder selected"}
            </span>
            <Button variant="secondary" size="sm" icon={<FolderOpen size={14} />} onClick={onChooseFolder} disabled={disabled}>
              Change
            </Button>
          </div>
        </Field>

        <Field label="File name" htmlFor={ids.name} hint={<span className="tnum">.{settings.format} · approx. {formatBytes(size)}</span>}>
          <input
            id={ids.name}
            className="input"
            value={fileName}
            maxLength={120}
            spellCheck={false}
            disabled={disabled}
            onChange={(e) => onFileName(e.target.value)}
          />
        </Field>
      </div>
    </section>
  );
}
