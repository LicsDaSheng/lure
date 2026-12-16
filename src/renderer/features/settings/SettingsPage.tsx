import * as Switch from '@radix-ui/react-switch';
import {
  Archive,
  ArrowLeft,
  Cpu,
  Moon,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import type { Preferences } from '../../../shared/ipc';
import { ModelManagement } from '../models/ModelManagement';
import type { useModelSnapshot } from '../models/useModelSnapshot';
import { ArchivedProjects } from './ArchivedProjects';
import { NetworkProxy } from './NetworkProxy';

export type SettingsSection = 'general' | 'models' | 'archived';
const sections = [
  { key: 'general', title: '通用设置', icon: SlidersHorizontal },
  { key: 'models', title: '模型设置', icon: Cpu },
  { key: 'archived', title: '已归档项目', icon: Archive },
] as const;

export function SettingsPage({
  section,
  select,
  leave,
  models,
  theme,
  saving,
  failed,
  change,
}: {
  section: SettingsSection;
  select: (section: SettingsSection) => void;
  leave: () => void;
  models: ReturnType<typeof useModelSnapshot>;
  theme: Preferences['theme'] | undefined;
  saving: boolean;
  failed: boolean;
  change: (dark: boolean) => void;
}) {
  const dark = theme === 'dark';
  const empty = models.data?.providers.length === 0;
  return (
    <main className="settings-page">
      <header className="settings-header">
        <h1>设置</h1>
        <button className="model-button" type="button" onClick={leave}>
          <ArrowLeft size={16} aria-hidden="true" />
          {section === 'models' && empty ? '稍后配置' : '返回工作区'}
        </button>
      </header>
      <div className="settings-layout">
        <nav className="panel settings-menu" aria-label="设置菜单">
          {sections.map(({ key, title, icon: Icon }) => (
            <button
              key={key}
              className="settings-menu-item"
              type="button"
              aria-current={section === key ? 'page' : undefined}
              onClick={() => select(key)}
            >
              <Icon size={17} aria-hidden="true" />
              {title}
            </button>
          ))}
        </nav>
        <div className="settings-content">
          {section === 'general' ? (
            <section
              className="panel settings-general"
              aria-labelledby="general-settings-title"
            >
              <header className="settings-section-heading">
                <h2 id="general-settings-title">通用设置</h2>
              </header>
              <div className="row">
                {dark ? (
                  <Moon aria-hidden="true" />
                ) : (
                  <Sun aria-hidden="true" />
                )}
                <div className="grow">
                  <h3>深色模式</h3>
                  <p>{dark ? 'Dracula Dark' : 'Lavender Light'}</p>
                </div>
                <Switch.Root
                  aria-label="深色模式"
                  checked={dark}
                  disabled={!theme || saving}
                  onCheckedChange={change}
                >
                  <Switch.Thumb />
                </Switch.Root>
              </div>
              {failed && (
                <p className="settings-message" role="alert">
                  偏好读写失败，请检查数据目录权限。
                </p>
              )}
              <NetworkProxy />
            </section>
          ) : section === 'archived' ? (
            <ArchivedProjects />
          ) : (
            <ModelManagement {...models} />
          )}
        </div>
      </div>
    </main>
  );
}
