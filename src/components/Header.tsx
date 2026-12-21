import { FilePlus2, FolderOpen, Save, Settings, SquareTerminal } from "lucide-react";
import { AppIcon } from "./AppIcon";
import { useI18n } from "../i18n";
import { Button, Tooltip } from "./ui";

interface Props {
  version: string;
  onOpenSettings: () => void;
  /** Name of the open project file; null = not saved to a file yet. */
  project: string | null;
  unsaved: boolean;
  busy: boolean;
  canSave: boolean;
  onNew: () => void;
  onOpen: () => void;
  onSave: () => void;
  onSaveAs: () => void;
  onCommandLine: () => void;
}

export function Header({ version, onOpenSettings, project, unsaved, busy, canSave, onNew, onOpen, onSave, onSaveAs, onCommandLine }: Props) {
  const { t } = useI18n();
  return (
    <header className="app-header">
      <div className="app-header__brand">
        <AppIcon size={24} />
        <h1 className="app-header__title">BRNV Audio Looper</h1>
        {version && <span className="app-header__version">v{version}</span>}
        {(project || canSave) && (
          <span className="app-header__project" title={unsaved ? t("project.unsaved") : undefined}>
            <span className="app-header__project-name">{project ?? t("project.untitled")}</span>
            {unsaved && <span className="app-header__dot" aria-label={t("project.unsaved")} />}
          </span>
        )}
      </div>
      <div className="app-header__actions">
        <Tooltip content={`${t("project.new")} · Ctrl+Shift+N`} side="bottom">
          <Button variant="ghost" size="sm" icon={<FilePlus2 size={15} />} aria-label={t("project.new")} onClick={onNew} disabled={busy} />
        </Tooltip>
        <Tooltip content={`${t("project.open")} · Ctrl+Shift+O`} side="bottom">
          <Button variant="ghost" size="sm" icon={<FolderOpen size={15} />} aria-label={t("project.open")} onClick={onOpen} disabled={busy} />
        </Tooltip>
        <Tooltip content={`${t("project.save")} · Ctrl+S — ${t("project.saveAs")} · Ctrl+Shift+S`} side="bottom">
          <Button
            variant="ghost"
            size="sm"
            icon={<Save size={15} />}
            aria-label={t("project.save")}
            onClick={onSave}
            onContextMenu={(e) => {
              e.preventDefault();
              onSaveAs();
            }}
            disabled={!canSave}
          />
        </Tooltip>
        <Tooltip content={`${t("cmd.title")} · Ctrl+Shift+K`} side="bottom">
          <Button variant="ghost" size="sm" icon={<SquareTerminal size={15} />} aria-label={t("cmd.title")} onClick={onCommandLine} disabled={busy} />
        </Tooltip>
        <span className="app-header__sep" aria-hidden />
        <Tooltip content={t("app.settings")} side="bottom">
          <Button variant="ghost" icon={<Settings size={16} />} aria-label={t("app.settings")} onClick={onOpenSettings} />
        </Tooltip>
      </div>
    </header>
  );
}
