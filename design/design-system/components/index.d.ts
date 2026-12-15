import * as React from "react";
export type IconName = "home" | "shorts" | "compose" | "message" | "profile" | "search" | "bell" | "more" | "back" | "heart" | "comment" | "repost" | "bookmark" | "share" | "gift" | "phone" | "mic" | "add" | "edit" | "music" | "eye-off" | "pin" | "images" | "calendar" | "character" | "sent" | "read" | "sending" | "failed" | "send" | "close" | "play" | "lock" | "points" | "language" | "member" | "wallet" | "invite" | "export" | "delete" | "help" | "logout" | "settings" | "sparkle" | "trend" | "shield" | "cash" | "people";
export interface IconProps { name: IconName; /** px, default 22 */ size?: number; /** 2.4px stroke for the current item */ strong?: boolean; /** solid fill; only for a liked heart and a saved bookmark */ filled?: boolean; /** accessible name; omit for decorative icons */ label?: string; }
export interface ButtonProps { variant?: "primary" | "secondary"; size?: "md" | "sm"; disabled?: boolean; onClick?: () => void; children: React.ReactNode; }
export interface IconButtonProps { icon: IconName; /** required accessible name */ label: string; variant?: "outline" | "plain"; onClick?: () => void; }
export interface ChipProps { selected?: boolean; onClick?: () => void; children: React.ReactNode; }
export interface AiTagProps { /** px, default 17 */ size?: number; /** localized accessible name, default "AI" */ label?: string; }
export interface VerifiedBadgeProps { kind?: "blue" | "gold"; /** px, default 18 */ size?: number; /** localized accessible name */ label?: string; }
export interface AvatarProps { /** outer px including the ring, default 52 */ size?: number; src?: string; alt?: string; /** active Story count, max 20 */ stories?: number; /** how many of them the viewer has not seen */ unseen?: number; }
export interface NameLineProps { name: string; verified?: boolean | "blue" | "gold"; ai?: boolean; size?: "md" | "lg"; /** localized accessible name for the badge */ verifiedLabel?: string; /** localized accessible name for the AI mark */ aiLabel?: string; /** language of the name */ lang?: string; }
export interface CreatorLineProps { /** creator handle without @ */ handle: string; href?: string; /** localized sentence with {creator}, default "由 {creator} 创建" */ template?: string; }
export interface UnreadBadgeProps { /** omit for a dot */ count?: number; label?: string; }
export interface SearchFieldProps { placeholder: string; value?: string; defaultValue?: string; onChange?: (e: React.ChangeEvent<HTMLInputElement>) => void; label?: string; }
export interface TabsProps { items: string[]; active?: number; onChange?: (index: number) => void; }
export interface BottomNavProps { active?: "home" | "shorts" | "compose" | "messages" | "profile"; unread?: boolean; /** localized accessible names keyed by item */ labels?: Record<string, string>; onChange?: (item: string) => void; }
export interface MessageBubbleProps { mine?: boolean; lang?: string; children: React.ReactNode; }
export interface NsfwMaskProps { /** false: content is blurred under the cover */ revealed?: boolean; onReveal?: () => void; /** localized accessible name of the cover */ label?: string; /** the image or video to cover; pass a low-resolution thumbnail until revealed */ children?: React.ReactNode; }
export interface SwitchProps { checked?: boolean; /** required accessible name */ label: string; disabled?: boolean; onChange?: (checked: boolean) => void; }
export interface TextFieldProps { label: string; value?: string; defaultValue?: string; placeholder?: string; /** right-aligned helper, e.g. a character count */ hint?: string; /** localized error text; shown under the field */ error?: string; multiline?: boolean; onChange?: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => void; }
export interface MessageMetaProps { /** already formatted for the locale, e.g. "21:02" */ time: string; /** only on the viewer's own messages */ status?: "sending" | "sent" | "read" | "failed"; /** localized accessible names keyed by status */ labels?: Record<string, string>; }
export interface ComposerProps { placeholder: string; value?: string; defaultValue?: string; onChange?: (e: React.ChangeEvent<HTMLInputElement>) => void; onSend?: () => void; onAdd?: () => void; onMic?: () => void; addLabel?: string; sendLabel?: string; micLabel?: string; }
export interface SheetProps { title?: string; /** accessible name when there is no title */ label?: string; children: React.ReactNode; }
export interface MenuRowProps { description?: string; /** e.g. a Switch or a radio mark */ trailing?: React.ReactNode; onClick?: () => void; children: React.ReactNode; }
export interface DialogProps { title: string; text?: string; /** buttons, stacked; primary first */ children: React.ReactNode; }
export interface SkeletonProps { /** px or CSS length, default 100% */ width?: number | string; /** px, default 12 */ height?: number; circle?: boolean; }
export interface EmptyStateProps { title: string; text?: string; icon?: IconName; /** optional action button */ children?: React.ReactNode; }
export interface PointsProps { /** already formatted, e.g. "1,200" */ value: string; /** "+" or "−" for ledger rows */ sign?: string; /** icon px, default 16 */ size?: number; /** localized accessible name of the icon, default "积分" */ label?: string; }
