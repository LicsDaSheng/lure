import { useCallback, useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { addProject, listProjects, type Project } from "./bridge";

type RegistrationFailure = { message: string; directory?: string };

export function useProjectCatalog() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState("");
  const [failure, setFailure] = useState<RegistrationFailure>();
  const [registration, setRegistration] = useState<"selecting" | "saving">();
  const registering = useRef(false);

  const reload = useCallback(async () => {
    setLoading(true);
    setReadError("");
    try {
      setProjects(await listProjects());
    } catch (reason) {
      setReadError(String(reason));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => void reload(), [reload]);

  async function register(directory?: string): Promise<Project | undefined> {
    if (registering.current || loading || readError) return;
    registering.current = true;
    setFailure(undefined);
    try {
      if (!directory) {
        setRegistration("selecting");
        const selected = await open({
          directory: true,
          multiple: false,
          title: "选择项目目录",
        });
        if (typeof selected !== "string") return;
        directory = selected;
      }
      const existing = projects.find((project) => project.path === directory);
      if (existing) return existing;
      setRegistration("saving");
      // 目录末段名称与规范化路径由原生项目登记统一生成。
      const next = await addProject(directory, "");
      const added = next.at(-1);
      if (!added) throw new Error("未收到已登记的项目");
      setProjects(next);
      return added;
    } catch (reason) {
      setFailure({ message: String(reason), directory });
    } finally {
      registering.current = false;
      setRegistration(undefined);
    }
  }

  return {
    projects,
    loading,
    readError,
    reload,
    registration,
    failure,
    register,
    registering,
  };
}
