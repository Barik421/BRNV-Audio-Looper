import { CheckCircle2, AlertCircle, FileText, X } from "lucide-react";
import { useEffect, useRef } from "react";
import type { EngineStatus } from "../lib/types";
import type { Settings } from "../state/useSettings";
import { AppIcon } from "./AppIcon";
import { Button, Field, Segmented } from "./ui";

interface Props {
  open: boolean;
  onClose: () => void;
  settings: Settings;
  update: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
  onReset: () => void;
  engine: EngineStatus | null;
  version: string;
  onOpenLicenses: () => void;
}

export function SettingsDialog({ open, onClose, settings, update, onReset, engine, version, onOpenLicenses }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog ref={ref} className="dialog" aria-labelledby="settings-title" onClose={onClose} onCancel={onClose}>
      <div className="dialog__head">
        <h2 id="settings-title" className="dialog__title">Settings</h2>
        <Button variant="ghost" size="sm" icon={<X size={15} />} aria-label="Close settings" onClick={onClose} />
      </div>
      <div className="dialog__body">
        <Field label="Output sample rate" hint="44.1 kHz is standard for music. 48 kHz suits video projects.">
          <Segmented
            label="Output sample rate"
            value={String(settings.sampleRate) as "44100" | "48000"}
            onChange={(v) => update("sampleRate", Number(v) as 44100 | 48000)}
            options={[
              { value: "44100", label: "44.1 kHz" },
              { value: "48000", label: "48 kHz" },
            ]}
          />
        </Field>

        <div className="field">
          <div className="field__label">Audio engine</div>
          <div className={`engine-status${engine?.available ? " is-ok" : " is-bad"}`}>
            {engine?.available ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
            <span>{engine ? (engine.available ? `FFmpeg ${engine.ffmpegVersion ?? ""} — ready` : engine.message) : "Checking…"}</span>
          </div>
        </div>

        <div className="about">
          <AppIcon size={36} />
          <div>
            <div className="about__name">BRNV Audio Looper</div>
            <div className="about__meta tnum">Version {version} · All features free · Works fully offline</div>
          </div>
        </div>
        <p className="about__legal">
          Audio decoding and encoding use FFmpeg, licensed under the GNU LGPL v3 or later. FFmpeg is shipped as separate, unmodified
          executables. Its license and source information are included with the app.
        </p>
      </div>
      <div className="dialog__foot">
        <Button variant="ghost" icon={<FileText size={14} />} onClick={onOpenLicenses}>
          Open License Files
        </Button>
        <span className="dialog__spacer" />
        <Button variant="ghost" onClick={onReset}>
          Reset to Defaults
        </Button>
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </div>
    </dialog>
  );
}
