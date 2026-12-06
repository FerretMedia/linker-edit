import Clapperboard from "@lucide/svelte/icons/clapperboard";
import Image from "@lucide/svelte/icons/image";
import MonitorSmartphone from "@lucide/svelte/icons/monitor-smartphone";
import { PROJECT_KINDS } from "#shared/project-kind.ts";
import { COMPUTER_ROLES, type AppMeta, type ComputerRole } from "#shared/protocol.ts";

/** What each role is called and turns on, as Settings, General shows them. */
export const ROLES: Record<ComputerRole, { label: string; description: string; Icon: typeof Clapperboard }> = {
  manager: {
    label: "Manager",
    description: "Works on your other computers from here, over Linker Connect or Tailscale.",
    Icon: MonitorSmartphone,
  },
  graphics: {
    label: "Graphics editor",
    description: "Makes graphics in GIMP and Figma here: graphic and graphic design projects, thumbnails and templates.",
    Icon: Image,
  },
  video: {
    label: "Video editor",
    description: "Edits in DaVinci Resolve here, with the speech engine for transcripts.",
    Icon: Clapperboard,
  },
};

/** A computer's roles; an older Linker-Edit, which can't say, does everything. */
export const rolesOf = (app: AppMeta): readonly ComputerRole[] => app.roles ?? COMPUTER_ROLES;

/** False on a manager only: its projects are on the user's other computers. Chats, on every computer, don't count. */
export const takesProjects = (roles: readonly ComputerRole[]) => Object.values(PROJECT_KINDS).some(({ role }) => role !== null && roles.includes(role));
