// UI and generic project icons, from Phosphor (tree-shaken named imports).
// Brand / tech logos come from Simple Icons instead (see EntityIcon).
import {
  Archive, ArrowClockwise, Check, Copy, Plugs, QrCode, ShareNetwork, ArrowSquareOut, Bell, Book, Brain, Calendar, CaretRight, ChartBar, ChatCircle,
  Cloud, Code, Cpu, CreditCard, Database, DeviceMobile, DotsThree, Envelope, Eraser, FileText, Flask, Folder,
  GameController, Gear, GitBranch, Globe, HardDrives, Image, Lightning, Lock, MagnifyingGlass, MapPin, Package,
  Play, Plus, Robot, SidebarSimple, Rocket, ShieldCheck, ShoppingCart, Stack, Stop, Storefront, TerminalWindow, Trash,
  UploadSimple, Users, WarningCircle, WebhooksLogo, Wrench, X, type Icon as PhosphorIcon,
} from "@phosphor-icons/react";

const icons = {
  // actions
  play: Play,
  stop: Stop,
  restart: ArrowClockwise,
  more: DotsThree,
  plus: Plus,
  external: ArrowSquareOut,
  logs: FileText,
  clear: Eraser,
  chevron: CaretRight,
  archive: Archive,
  trash: Trash,
  close: X,
  search: MagnifyingGlass,
  sidebar: SidebarSimple,
  upload: UploadSimple,
  copy: Copy,
  check: Check,
  qr: QrCode,
  share: ShareNetwork,
  ports: Plugs,
  warning: WarningCircle,
  // generic project / service icons
  globe: Globe,
  folder: Folder,
  server: HardDrives,
  database: Database,
  terminal: TerminalWindow,
  code: Code,
  bolt: Lightning,
  cloud: Cloud,
  box: Package,
  layers: Stack,
  cpu: Cpu,
  phone: DeviceMobile,
  rocket: Rocket,
  mail: Envelope,
  lock: Lock,
  shield: ShieldCheck,
  chart: ChartBar,
  flask: Flask,
  gear: Gear,
  bot: Robot,
  brain: Brain,
  image: Image,
  cart: ShoppingCart,
  store: Storefront,
  card: CreditCard,
  users: Users,
  chat: ChatCircle,
  bell: Bell,
  calendar: Calendar,
  map: MapPin,
  game: GameController,
  book: Book,
  wrench: Wrench,
  git: GitBranch,
  webhook: WebhooksLogo,
} satisfies Record<string, PhosphorIcon>;

export type IconName = keyof typeof icons;

/** Icons offered for projects and services, in picker order. */
export const GENERIC_ICONS: IconName[] = [
  "globe", "server", "database", "terminal", "code", "box", "layers", "cloud", "bolt", "cpu",
  "phone", "rocket", "bot", "brain", "mail", "chat", "bell", "lock", "shield", "chart", "flask", "gear",
  "image", "cart", "store", "card", "users", "calendar", "map", "game", "book", "wrench", "git", "webhook", "folder",
];

const FILLED = new Set<IconName>(["play", "stop"]);

export function Icon({ name, size = 14 }: { name: IconName; size?: number }) {
  const Glyph = icons[name];
  return <Glyph size={size} weight={FILLED.has(name) ? "fill" : "regular"} aria-hidden style={{ flex: "none" }} />;
}

export const isIconName = (s: string): s is IconName => s in icons;
