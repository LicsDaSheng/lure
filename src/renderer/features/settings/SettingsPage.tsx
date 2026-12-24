import {
  Archive,
  ArrowLeft,
  BookOpen,
  ChevronDown,
  Cpu,
  Search,
  Settings,
} from 'lucide-react';
import { useState } from 'react';
import type { Preferences } from '../../../shared/ipc';
import { ModelManagement } from '../models/ModelManagement';
import type { useModelSnapshot } from '../models/useModelSnapshot';
import { ArchivedProjects } from './ArchivedProjects';
import { NetworkProxy } from './NetworkProxy';
import { SettingSwitch } from './SettingSwitch';
import {
  type SkillContext,
  SkillsSettings,
  userSkillDirectories,
} from './SkillsSettings';

const groups = [
  {
    title: '应用',
    items: [
      {
        key: 'general',
        title: '通用设置',
        icon: Settings,
        keywords:
          '常规 权限 Agent 检索全局知识 外观与对话 深色模式 主题 对话详细程度 启用网络代理 HTTP HTTPS',
      },
      {
        key: 'models',
        title: '模型设置',
        icon: Cpu,
        keywords:
          '模型提供商 OpenAI Codex ChatGPT DeepSeek OpenAI 兼容接口 兼容模式 API Key 网关 授权 手动添加模型 常用 默认模型',
      },
      {
        key: 'skills',
        title: 'Skills',
        icon: BookOpen,
        keywords: `技能 用户技能 项目技能 技能目录 Pi Roam SKILL.md ${userSkillDirectories}`,
      },
    ],
  },
  {
    title: '数据管理',
    items: [
      {
        key: 'archived',
        title: '已归档项目',
        icon: Archive,
        keywords: '恢复项目',
      },
    ],
  },
] as const;

export type SettingsSection = (typeof groups)[number]['items'][number]['key'];

type Navigation = {
  section: SettingsSection;
  select: (section: SettingsSection) => void;
  leave: () => void;
};

function SettingsMenu({
  section,
  select,
  leave,
  skip,
}: Navigation & { skip: boolean }) {
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const results = groups
    .map(({ title, items }) => ({
      title,
      items: items.filter((item) =>
        `${title} ${item.title} ${item.keywords}`.toLowerCase().includes(term),
      ),
    }))
    .filter((group) => group.items.length);

  function open(key: SettingsSection) {
    setQuery('');
    select(key);
  }

  return (
    <nav className="settings-menu" aria-label="设置菜单">
      <button className="settings-back" type="button" onClick={leave}>
        <ArrowLeft size={16} aria-hidden="true" />
        {skip ? '稍后配置' : '返回工作区'}
      </button>
      <label className="settings-search">
        <Search size={15} aria-hidden="true" />
        <input
          type="search"
          spellCheck={false}
          aria-label="搜索设置"
          placeholder="搜索"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape') setQuery('');
            const first = results[0]?.items[0];
            if (event.key === 'Enter' && term && first) open(first.key);
          }}
        />
      </label>
      <div className="settings-menu-groups">
        {results.map(({ title, items }) => (
          <div className="settings-menu-group" key={title}>
            <h2>{title}</h2>
            {items.map(({ key, title, icon: Icon }) => (
              <button
                key={key}
                className="settings-menu-item"
                type="button"
                aria-current={section === key ? 'page' : undefined}
                onClick={() => open(key)}
              >
                <Icon size={16} aria-hidden="true" />
                {title}
              </button>
            ))}
          </div>
        ))}
        {!results.length && <p role="status">未找到相关设置</p>}
      </div>
    </nav>
  );
}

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

type GeneralProps = {
  preferences: Preferences | undefined;
  saving: boolean;
  failed: boolean;
  change: (patch: Partial<Preferences>) => void;
};

function GeneralSettings({
  preferences,
  saving,
  failed,
  change,
}: GeneralProps) {
  const dark = preferences?.theme === 'dark';
  const detail = preferences?.transcriptDetail ?? 1;
  return (
    <section aria-labelledby="general-settings-title">
      <header className="settings-section-heading">
        <h1 id="general-settings-title">通用设置</h1>
        <p>管理应用权限、外观、对话和网络偏好</p>
      </header>
      {failed && (
        <p className="settings-message" role="alert">
          偏好读写失败，请检查数据目录权限。
        </p>
      )}
      <section className="settings-group">
        <h2>权限</h2>
        <SettingSwitch
          label="Agent 检索全局知识"
          description="所有项目的 Agent 可按需读取已审核的知识，检索结果可能发送给所选模型。关闭后仍可手动引用。"
          checked={preferences?.agentKnowledge ?? true}
          disabled={!preferences || saving}
          onCheckedChange={(agentKnowledge) => change({ agentKnowledge })}
        />
      </section>
      <section className="settings-group">
        <h2>外观与对话</h2>
        <SettingSwitch
          label="深色模式"
          description={`当前主题：${dark ? 'Graphite Dark' : 'Lavender Light'}`}
          checked={dark}
          disabled={!preferences || saving}
          onCheckedChange={(checked) =>
            change({ theme: checked ? 'dark' : 'light' })
          }
        />
        <div className="settings-row settings-detail">
          <div>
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
          <div className="settings-select">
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
            <ChevronDown size={14} aria-hidden="true" />
          </div>
        </div>
      </section>
      <NetworkProxy />
    </section>
  );
}

export function SettingsPage({
  section,
  select,
  leave,
  models,
  skills,
  ...general
}: Navigation &
  GeneralProps & {
    models: ReturnType<typeof useModelSnapshot>;
    skills: SkillContext;
  }) {
  const [modelPage, resetModelPage] = useState(0);
  return (
    <main className="settings-page" aria-label="设置">
      <SettingsMenu
        section={section}
        select={(next) => {
          if (section === 'models' && next === section)
            resetModelPage((key) => key + 1);
          select(next);
        }}
        leave={leave}
        skip={section === 'models' && models.data?.providers.length === 0}
      />
      <div className="settings-pane">
        <div className="settings-content" key={section}>
          {section === 'general' ? (
            <GeneralSettings {...general} />
          ) : section === 'skills' ? (
            <SkillsSettings {...skills} />
          ) : section === 'archived' ? (
            <ArchivedProjects />
          ) : (
            <ModelManagement key={modelPage} {...models} leave={leave} />
          )}
        </div>
      </div>
    </main>
  );
}
