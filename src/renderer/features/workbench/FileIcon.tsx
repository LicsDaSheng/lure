import {
  Braces,
  File,
  FileCode2,
  FileImage,
  FileText,
  Hash,
} from 'lucide-react';
export function FileIcon({ path }: { path: string }) {
  const ext = path.split('.').at(-1)?.toLowerCase() ?? '';
  const Icon = /^(css|less|scss)$/.test(ext)
    ? Hash
    : /^(js|jsx|ts|tsx|py|rs|java|sh|go|c|cpp|vue|html)$/.test(ext)
      ? FileCode2
      : /^(json|yaml|toml|yml)$/.test(ext)
        ? Braces
        : /^(md|mdx|txt)$/.test(ext)
          ? FileText
          : /^(png|jpeg|jpg|gif|svg|webp)$/.test(ext)
            ? FileImage
            : File;
  return <Icon size={15} aria-hidden="true" className="file-icon" />;
}
