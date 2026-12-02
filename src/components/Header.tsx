import { Settings } from "lucide-react";
import { AppIcon } from "./AppIcon";
import { useI18n } from "../i18n";
import { Button, Tooltip } from "./ui";

export function Header({ version, onOpenSettings }: { version: string; onOpenSettings: () => void }) {
  const { t } = useI18n();
  return (
    <header className="app-header">
      <div className="app-header__brand">
        <AppIcon size={24} />
        <h1 className="app-header__title">BRNV Audio Looper</h1>
        {version && <span className="app-header__version">v{version}</span>}
      </div>
      <Tooltip content={t("app.settings")} side="bottom">
        <Button variant="ghost" icon={<Settings size={16} />} aria-label={t("app.settings")} onClick={onOpenSettings} />
      </Tooltip>
    </header>
  );
}
