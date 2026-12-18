import * as Switch from '@radix-ui/react-switch';
import {
  Archive,
  ArrowLeft,
  BookOpen,
  Cpu,
  MessagesSquare,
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

const detailOptions = [
  {
    value: 1,
    name: '精简回答',
    description:
      '仅显示最终回答，每轮的中间说明、思考和工具调用合并为一条摘要。',
  },
  {
    value: 2,
    name: '活动摘要',
    description: '实时显示回复和中间说明，正文之间的思考和工具调用合并为摘要。',
  },
  {
    value: 3,
    name: '分组步骤',
    description: '单独显示思考，完成后折叠；连续的工具调用分组显示。',
  },
  {
    value: 4,
    name: '逐项展示',
    description: '默认展开思考，逐条显示工具调用。',
  },
] as const;

export function SettingsPage({
  section,
  select,
  leave,
  models,
  preferences,
  saving,
  failed,
  change,
}: {
  section: SettingsSection;
  select: (section: SettingsSection) => void;
  leave: () => void;
  models: ReturnType<typeof useModelSnapshot>;
  preferences: Preferences | undefined;
  saving: boolean;
  failed: boolean;
  change: (patch: Partial<Preferences>) => void;
}) {
  const dark = preferences?.theme === 'dark';
  const detail = preferences?.transcriptDetail ?? 1;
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
                  <p>{dark ? 'Graphite Dark' : 'Lavender Light'}</p>
                </div>
                <Switch.Root
                  aria-label="深色模式"
                  checked={dark}
                  disabled={!preferences || saving}
                  onCheckedChange={(checked) =>
                    change({ theme: checked ? 'dark' : 'light' })
                  }
                >
                  <Switch.Thumb />
                </Switch.Root>
              </div>
              <div className="row settings-detail">
                <MessagesSquare aria-hidden="true" />
                <div className="grow">
                  <h3>
                    <label htmlFor="transcript-detail">对话详细程度</label>
                  </h3>
                  <p id="transcript-description">
                    {
                      detailOptions.find((option) => option.value === detail)
                        ?.description
                    }
                  </p>
                </div>
                <select
                  id="transcript-detail"
                  aria-describedby="transcript-description"
                  value={detail}
                  disabled={!preferences || saving}
                  onChange={(event) => {
                    const option = detailOptions.find(
                      (item) => item.value === Number(event.target.value),
                    );
                    if (option) change({ transcriptDetail: option.value });
                  }}
                >
                  {detailOptions.map(({ value, name }) => (
                    <option key={value} value={value}>
                      {value} 档 · {name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="row">
                <BookOpen aria-hidden="true" />
                <div className="grow">
                  <h3>Agent 检索全局知识</h3>
                  <p id="knowledge-description">
                    所有项目的 Agent
                    可按需读取已审核的知识，检索结果可能发送给所选模型。关闭后仍可手动引用。
                  </p>
                </div>
                <Switch.Root
                  aria-label="Agent 检索全局知识"
                  aria-describedby="knowledge-description"
                  checked={preferences?.agentKnowledge ?? true}
                  disabled={!preferences || saving}
                  onCheckedChange={(agentKnowledge) =>
                    change({ agentKnowledge })
                  }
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
