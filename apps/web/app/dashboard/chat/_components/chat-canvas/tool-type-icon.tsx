import {
  FileCode2,
  FilePenLine,
  FileSearch,
  FolderOpen,
  Globe,
  History,
  ImageIcon,
  ScrollText,
  Search,
  TerminalSquare,
  Wrench,
} from "lucide-react";

export function ToolTypeIcon({ toolName }: { toolName: string }) {
  switch (toolName) {
    case "ls":
      return <FolderOpen className="size-3.5 text-muted-foreground/75" />;
    case "read_file":
      return <ScrollText className="size-3.5 text-muted-foreground/75" />;
    case "glob":
      return <FileSearch className="size-3.5 text-muted-foreground/75" />;
    case "grep":
      return <Search className="size-3.5 text-muted-foreground/75" />;
    case "write_file":
      return <FilePenLine className="size-3.5 text-muted-foreground/75" />;
    case "edit_file":
      return <FileCode2 className="size-3.5 text-muted-foreground/75" />;
    case "execute":
      return <TerminalSquare className="size-3.5 text-muted-foreground/75" />;
    case "web_fetch":
    case "web_search":
      return <Globe className="size-3.5 text-muted-foreground/75" />;
    case "chat_search":
    case "chat_read":
      return <History className="size-3.5 text-muted-foreground/75" />;
    case "generate_image":
      return <ImageIcon className="size-3.5 text-muted-foreground/75" />;
    default:
      if (
        toolName.startsWith("search_notion") ||
        toolName.startsWith("read_notion") ||
        toolName.startsWith("create_notion") ||
        toolName.startsWith("append_notion") ||
        toolName.startsWith("update_notion") ||
        toolName.startsWith("delete_notion")
      ) {
        return <FileSearch className="size-3.5 text-muted-foreground/75" />;
      }
      return <Wrench className="size-3.5 text-muted-foreground/75" />;
  }
}
