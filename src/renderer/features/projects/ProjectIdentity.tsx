import { Folder, FolderOpen, Server } from 'lucide-react';
import type { Project } from '../../../shared/projects';

export function ProjectIcon({
  project,
  size,
  open,
}: {
  project: Project;
  size: number;
  open?: boolean;
}) {
  const Icon = project.machine ? Server : open ? FolderOpen : Folder;
  return <Icon size={size} aria-hidden="true" />;
}

export function projectLabel({ name, machine }: Project) {
  return machine ? `${name} · ${machine.name}` : name;
}

export function projectLocation(project: Project, path = project.path) {
  return project.machine ? `SSH · ${project.machine.name} · ${path}` : path;
}
