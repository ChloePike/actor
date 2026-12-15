/* @ds-bundle: {"format": 4, "namespace": "SocialUI", "components": [{"name": "Icon"}, {"name": "Button"}, {"name": "IconButton"}, {"name": "Chip"}, {"name": "AiTag"}, {"name": "VerifiedBadge"}, {"name": "Avatar"}, {"name": "NameLine"}, {"name": "CreatorLine"}, {"name": "UnreadBadge"}, {"name": "SearchField"}, {"name": "Tabs"}, {"name": "BottomNav"}, {"name": "MessageBubble"}, {"name": "NsfwMask"}, {"name": "Switch"}, {"name": "TextField"}, {"name": "MessageMeta"}, {"name": "Composer"}, {"name": "Sheet"}, {"name": "MenuRow"}, {"name": "Dialog"}, {"name": "Skeleton"}, {"name": "EmptyState"}, {"name": "Points"}]} */
(function () {
  var R = window.React, h = R.createElement;
  var PATHS = {"home": "<path d=\"M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8\" /><path d=\"M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z\" />", "shorts": "<rect width=\"18\" height=\"18\" x=\"3\" y=\"3\" rx=\"2\" /><path d=\"m9 8 6 4-6 4Z\" />", "compose": "<rect width=\"18\" height=\"18\" x=\"3\" y=\"3\" rx=\"2\" /><path d=\"M8 12h8\" /><path d=\"M12 8v8\" />", "message": "<rect width=\"20\" height=\"16\" x=\"2\" y=\"4\" rx=\"2\" /><path d=\"m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7\" />", "profile": "<path d=\"M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2\" /><circle cx=\"12\" cy=\"7\" r=\"4\" />", "search": "<circle cx=\"11\" cy=\"11\" r=\"8\" /><path d=\"m21 21-4.3-4.3\" />", "bell": "<path d=\"M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9\" /><path d=\"M10.3 21a1.94 1.94 0 0 0 3.4 0\" />", "more": "<circle cx=\"12\" cy=\"12\" r=\"1\" /><circle cx=\"19\" cy=\"12\" r=\"1\" /><circle cx=\"5\" cy=\"12\" r=\"1\" />", "back": "<path d=\"m15 18-6-6 6-6\" />", "heart": "<path d=\"M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z\" />", "comment": "<path d=\"M7.9 20A9 9 0 1 0 4 16.1L2 22Z\" />", "repost": "<path d=\"m2 9 3-3 3 3\" /><path d=\"M13 18H7a2 2 0 0 1-2-2V6\" /><path d=\"m22 15-3 3-3-3\" /><path d=\"M11 6h6a2 2 0 0 1 2 2v10\" />", "bookmark": "<path d=\"m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z\" />", "share": "<path d=\"M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8\" /><polyline points=\"16 6 12 2 8 6\" /><line x1=\"12\" x2=\"12\" y1=\"2\" y2=\"15\" />", "gift": "<rect x=\"3\" y=\"8\" width=\"18\" height=\"4\" rx=\"1\" /><path d=\"M12 8v13\" /><path d=\"M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7\" /><path d=\"M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5\" />", "phone": "<path d=\"M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z\" />", "mic": "<path d=\"M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z\" /><path d=\"M19 10v2a7 7 0 0 1-14 0v-2\" /><line x1=\"12\" x2=\"12\" y1=\"19\" y2=\"22\" />", "add": "<path d=\"M5 12h14\" /><path d=\"M12 5v14\" />", "edit": "<path d=\"M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7\" /><path d=\"M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z\" />", "music": "<path d=\"M9 18V5l12-2v13\" /><circle cx=\"6\" cy=\"18\" r=\"3\" /><circle cx=\"18\" cy=\"16\" r=\"3\" />", "eye-off": "<path d=\"M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49\" /><path d=\"M14.084 14.158a3 3 0 0 1-4.242-4.242\" /><path d=\"M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143\" /><path d=\"m2 2 20 20\" />", "pin": "<path d=\"M12 17v5\" /><path d=\"M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z\" />", "images": "<path d=\"M18 22H4a2 2 0 0 1-2-2V6\" /><path d=\"m22 13-1.296-1.296a2.41 2.41 0 0 0-3.408 0L11 18\" /><circle cx=\"12\" cy=\"8\" r=\"2\" /><rect width=\"16\" height=\"16\" x=\"6\" y=\"2\" rx=\"2\" />", "calendar": "<path d=\"M8 2v4\" /><path d=\"M16 2v4\" /><rect width=\"18\" height=\"18\" x=\"3\" y=\"4\" rx=\"2\" /><path d=\"M3 10h18\" />", "character": "<path d=\"M12 8V4H8\" /><rect width=\"16\" height=\"12\" x=\"4\" y=\"8\" rx=\"2\" /><path d=\"M2 14h2\" /><path d=\"M20 14h2\" /><path d=\"M15 13v2\" /><path d=\"M9 13v2\" />", "sent": "<path d=\"M20 6 9 17l-5-5\" />", "read": "<path d=\"M18 6 7 17l-5-5\" /> <path d=\"m22 10-7.5 7.5L13 16\" />", "sending": "<circle cx=\"12\" cy=\"12\" r=\"10\" /> <polyline points=\"12 6 12 12 16 14\" />", "failed": "<circle cx=\"12\" cy=\"12\" r=\"10\" /> <line x1=\"12\" x2=\"12\" y1=\"8\" y2=\"12\" /> <line x1=\"12\" x2=\"12.01\" y1=\"16\" y2=\"16\" />", "send": "<path d=\"m5 12 7-7 7 7\" /> <path d=\"M12 19V5\" />", "close": "<path d=\"M18 6 6 18\" /> <path d=\"m6 6 12 12\" />", "play": "<polygon points=\"6 3 20 12 6 21 6 3\" />", "lock": "<rect width=\"18\" height=\"11\" x=\"3\" y=\"11\" rx=\"2\" ry=\"2\" /> <path d=\"M7 11V7a5 5 0 0 1 10 0v4\" />", "points": "<circle cx=\"8\" cy=\"8\" r=\"6\" /> <path d=\"M18.09 10.37A6 6 0 1 1 10.34 18\" /> <path d=\"M7 6h1v4\" /> <path d=\"m16.71 13.88.7.71-2.82 2.82\" />", "language": "<circle cx=\"12\" cy=\"12\" r=\"10\" /> <path d=\"M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20\" /> <path d=\"M2 12h20\" />", "member": "<path d=\"M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z\" /> <path d=\"m9 12 2 2 4-4\" />", "wallet": "<path d=\"M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1\" /> <path d=\"M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4\" />", "invite": "<path d=\"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2\" /> <circle cx=\"9\" cy=\"7\" r=\"4\" /> <line x1=\"19\" x2=\"19\" y1=\"8\" y2=\"14\" /> <line x1=\"22\" x2=\"16\" y1=\"11\" y2=\"11\" />", "export": "<path d=\"M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4\" /> <polyline points=\"7 10 12 15 17 10\" /> <line x1=\"12\" x2=\"12\" y1=\"15\" y2=\"3\" />", "delete": "<path d=\"M3 6h18\" /> <path d=\"M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6\" /> <path d=\"M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2\" /> <line x1=\"10\" x2=\"10\" y1=\"11\" y2=\"17\" /> <line x1=\"14\" x2=\"14\" y1=\"11\" y2=\"17\" />", "help": "<circle cx=\"12\" cy=\"12\" r=\"10\" /> <path d=\"M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3\" /> <path d=\"M12 17h.01\" />", "logout": "<path d=\"M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4\" /> <polyline points=\"16 17 21 12 16 7\" /> <line x1=\"21\" x2=\"9\" y1=\"12\" y2=\"12\" />", "settings": "<path d=\"M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z\" /> <circle cx=\"12\" cy=\"12\" r=\"3\" />", "sparkle": "<path d=\"M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z\" /> <path d=\"M20 3v4\" /> <path d=\"M22 5h-4\" /> <path d=\"M4 17v2\" /> <path d=\"M5 18H3\" />", "trend": "<polyline points=\"22 7 13.5 15.5 8.5 10.5 2 17\" /> <polyline points=\"16 7 22 7 22 13\" />", "shield": "<path d=\"M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z\" /> <path d=\"m9 12 2 2 4-4\" />", "cash": "<rect width=\"20\" height=\"12\" x=\"2\" y=\"6\" rx=\"2\" /> <circle cx=\"12\" cy=\"12\" r=\"2\" /> <path d=\"M6 12h.01M18 12h.01\" />", "people": "<path d=\"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2\" /> <circle cx=\"9\" cy=\"7\" r=\"4\" /> <path d=\"M22 21v-2a4 4 0 0 0-3-3.87\" /> <path d=\"M16 3.13a4 4 0 0 1 0 7.75\" />"};
  function cx() { var a = []; for (var i = 0; i < arguments.length; i++) if (arguments[i]) a.push(arguments[i]); return a.join(" "); }
  function Icon(p) {
    var size = p.size || 22;
    return h("svg", { className: "sui-icon", width: size, height: size, viewBox: "0 0 24 24", fill: p.filled ? "currentColor" : "none", stroke: "currentColor", strokeWidth: p.strong ? 2.4 : 1.8, strokeLinecap: "round", strokeLinejoin: "round", role: p.label ? "img" : undefined, "aria-label": p.label || undefined, "aria-hidden": p.label ? undefined : true, dangerouslySetInnerHTML: { __html: PATHS[p.name] || "" } });
  }
  function Button(p) {
    return h("button", { type: "button", className: cx("sui-btn", "sui-btn--" + (p.variant || "primary"), p.size === "sm" && "sui-btn--sm"), disabled: p.disabled, onClick: p.onClick }, p.children);
  }
  function IconButton(p) {
    return h("button", { type: "button", className: cx("sui-iconbtn", p.variant === "plain" && "sui-iconbtn--plain"), "aria-label": p.label, onClick: p.onClick }, h(Icon, { name: p.icon, size: p.variant === "plain" ? 22 : 20 }));
  }
  function Chip(p) {
    return h("button", { type: "button", className: cx("sui-chip", p.selected && "sui-chip--on"), "aria-pressed": !!p.selected, onClick: p.onClick }, p.children);
  }
  var BOT = "M12 1.9a1.7 1.7 0 00-.8 3.200V7H8a4 4 0 00-4 4v5a4 4 0 004 4h8a4 4 0 004-4v-5a4 4 0 00-4-4h-3.200V5.100A1.700 1.700 0 0012 1.900zM9 11.700a1.800 1.800 0 110 3.600 1.800 1.800 0 010-3.600zm6 0a1.800 1.800 0 110 3.600 1.800 1.800 0 010-3.600zM1.500 12.300a.8.8 0 011.600 0v2.400a.8.8 0 01-1.600 0zm19.400 0a.8.8 0 011.600 0v2.400a.8.8 0 01-1.600 0z";
  function AiTag(p) {
    var size = (p && p.size) || 17;
    return h("svg", { className: "sui-aitag", width: size, height: size, viewBox: "0 0 24 24", role: "img", "aria-label": (p && p.label) || "AI" }, h("path", { d: BOT, fillRule: "evenodd", fill: "currentColor" }));
  }
  var SEAL = "M12.00 0.85L12.44 0.91L12.86 1.10L13.25 1.40L13.62 1.77L13.95 2.19L14.25 2.62L14.53 3.03L14.80 3.37L15.08 3.64L15.39 3.82L15.73 3.91L16.12 3.92L16.56 3.86L17.04 3.78L17.56 3.69L18.09 3.62L18.61 3.62L19.10 3.69L19.53 3.85L19.88 4.12L20.15 4.47L20.31 4.90L20.38 5.39L20.38 5.91L20.31 6.44L20.22 6.96L20.14 7.44L20.08 7.88L20.09 8.27L20.18 8.61L20.36 8.92L20.63 9.20L20.97 9.47L21.38 9.75L21.81 10.05L22.23 10.38L22.60 10.75L22.90 11.14L23.09 11.56L23.15 12.00L23.09 12.44L22.90 12.86L22.60 13.25L22.23 13.62L21.81 13.95L21.38 14.25L20.97 14.53L20.63 14.80L20.36 15.08L20.18 15.39L20.09 15.73L20.08 16.12L20.14 16.56L20.22 17.04L20.31 17.56L20.38 18.09L20.38 18.61L20.31 19.10L20.15 19.53L19.88 19.88L19.53 20.15L19.10 20.31L18.61 20.38L18.09 20.38L17.56 20.31L17.04 20.22L16.56 20.14L16.12 20.08L15.73 20.09L15.39 20.18L15.08 20.36L14.80 20.63L14.53 20.97L14.25 21.38L13.95 21.81L13.62 22.23L13.25 22.60L12.86 22.90L12.44 23.09L12.00 23.15L11.56 23.09L11.14 22.90L10.75 22.60L10.38 22.23L10.05 21.81L9.75 21.38L9.47 20.97L9.20 20.63L8.92 20.36L8.61 20.18L8.27 20.09L7.88 20.08L7.44 20.14L6.96 20.22L6.44 20.31L5.91 20.38L5.39 20.38L4.90 20.31L4.47 20.15L4.12 19.88L3.85 19.53L3.69 19.10L3.62 18.61L3.62 18.09L3.69 17.56L3.78 17.04L3.86 16.56L3.92 16.12L3.91 15.73L3.82 15.39L3.64 15.08L3.37 14.80L3.03 14.53L2.62 14.25L2.19 13.95L1.77 13.62L1.40 13.25L1.10 12.86L0.91 12.44L0.85 12.00L0.91 11.56L1.10 11.14L1.40 10.75L1.77 10.38L2.19 10.05L2.62 9.75L3.03 9.47L3.37 9.20L3.64 8.92L3.82 8.61L3.91 8.27L3.92 7.88L3.86 7.44L3.78 6.96L3.69 6.44L3.62 5.91L3.62 5.39L3.69 4.90L3.85 4.47L4.12 4.12L4.47 3.85L4.90 3.69L5.39 3.62L5.91 3.62L6.44 3.69L6.96 3.78L7.44 3.86L7.88 3.92L8.27 3.91L8.61 3.82L8.92 3.64L9.20 3.37L9.47 3.03L9.75 2.62L10.05 2.19L10.38 1.77L10.75 1.40L11.14 1.10L11.56 0.91Z";
  function VerifiedBadge(p) {
    var size = p.size || 18, gold = p.kind === "gold";
    return h("svg", { className: "sui-verified", width: size, height: size, viewBox: "0 0 24 24", role: "img", "aria-label": p.label || (gold ? "Gold verified" : "Verified") },
      h("path", { d: SEAL, style: { fill: gold ? "var(--verified-gold)" : "var(--verified)" } }),
      h("path", { d: "M7.4 12.3l3.1 3.1 6.1-6.6", fill: "none", stroke: "#fff", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round" }));
  }
  function Avatar(p) {
    var size = p.size || 52, n = Math.min(p.stories || 0, 20), unseen = Math.min(p.unseen || 0, n);
    var img = { backgroundImage: p.src ? 'url("' + p.src + '")' : undefined };
    if (!n) return h("span", { className: "sui-avatar", style: { width: size, height: size }, role: "img", "aria-label": p.alt || "" }, h("span", { className: "sui-avatar__img", style: Object.assign({ left: 0, top: 0, width: size, height: size }, img) }));
    var C = 2 * Math.PI * 45, seg = C / n, gap = n > 1 ? Math.min(8, seg * 0.3) : 0, dash = seg - gap, seen = n - unseen, kids = [];
    kids.push(h("circle", { key: "a", className: unseen ? "sui-avatar__unseen" : "sui-avatar__seen", cx: 50, cy: 50, r: 45, fill: "none", strokeWidth: 4, strokeLinecap: n > 1 ? "round" : "butt", strokeDasharray: n > 1 ? dash + " " + gap : undefined }));
    if (unseen && seen && n > 1) {
      var arr = []; for (var i = 0; i < seen; i++) { arr.push(dash); arr.push(gap); }
      arr[arr.length - 1] = C - (seen * seg - gap);
      kids.push(h("circle", { key: "b", className: "sui-avatar__seen", cx: 50, cy: 50, r: 45, fill: "none", strokeWidth: 4.6, strokeLinecap: "round", strokeDasharray: arr.join(" ") }));
    }
    var pad = Math.round(size * 0.1);
    return h("span", { className: "sui-avatar", style: { width: size, height: size }, role: "img", "aria-label": p.alt || "" },
      h("svg", { width: size, height: size, viewBox: "0 0 100 100", "aria-hidden": true }, kids),
      h("span", { className: "sui-avatar__img", style: Object.assign({ left: pad, top: pad, width: size - 2 * pad, height: size - 2 * pad }, img) }));
  }
  function NameLine(p) {
    var big = p.size === "lg";
    return h("span", { className: cx("sui-nameline", big && "sui-nameline--lg") },
      h("span", { className: "sui-nameline__name", lang: p.lang || undefined }, p.name),
      p.verified ? h(VerifiedBadge, { kind: p.verified === "gold" ? "gold" : "blue", size: big ? 23 : 18, label: p.verifiedLabel }) : null,
      p.ai ? h(AiTag, { size: big ? 21 : 17, label: p.aiLabel }) : null);
  }
  function CreatorLine(p) {
    var parts = (p.template || "由 {creator} 创建").split("{creator}");
    return h("span", { className: "sui-creator" }, parts[0], h("a", { href: p.href || "#", dir: "ltr" }, "@" + p.handle), parts[1] || "");
  }
  function UnreadBadge(p) {
    if (p.count == null) return h("span", { className: "sui-unread sui-unread--dot", role: "img", "aria-label": p.label || "Unread" });
    return h("span", { className: "sui-unread", "aria-label": p.label || undefined }, p.count > 99 ? "99+" : String(p.count));
  }
  function SearchField(p) {
    return h("label", { className: "sui-search" }, h(Icon, { name: "search", size: 18 }), h("input", { type: "search", placeholder: p.placeholder, value: p.value, defaultValue: p.defaultValue, onChange: p.onChange, "aria-label": p.label || p.placeholder }));
  }
  function Tabs(p) {
    return h("div", { className: "sui-tabs", role: "tablist" }, (p.items || []).map(function (it, i) {
      var on = i === (p.active || 0);
      return h("button", { key: i, type: "button", role: "tab", "aria-selected": on, className: cx("sui-tab", on && "sui-tab--on"), onClick: function () { p.onChange && p.onChange(i); } }, it);
    }));
  }
  var NAV = [["home", "home"], ["shorts", "shorts"], ["compose", "compose"], ["messages", "message"], ["profile", "profile"]];
  function BottomNav(p) {
    var labels = p.labels || {};
    return h("nav", { className: "sui-nav" }, NAV.map(function (it) {
      var on = it[0] === p.active;
      return h("button", { key: it[0], type: "button", className: it[0] === "compose" ? "sui-nav__compose" : undefined, "aria-label": labels[it[0]] || it[0], "aria-current": on ? "page" : undefined, onClick: function () { p.onChange && p.onChange(it[0]); } },
        h(Icon, { name: it[1], size: it[0] === "compose" ? 26 : 24, strong: on }),
        it[0] === "messages" && p.unread ? h(UnreadBadge, {}) : null);
    }));
  }
  function MessageBubble(p) { return h("div", { className: cx("sui-bubble", p.mine && "sui-bubble--mine"), lang: p.lang || undefined, dir: "auto" }, p.children); }
  function NsfwMask(p) {
    var open = !!p.revealed;
    return h("div", { className: cx("sui-nsfw", open && "sui-nsfw--open") },
      h("div", { className: "sui-nsfw__content", "aria-hidden": open ? undefined : true }, p.children),
      open ? null : h("button", { type: "button", className: "sui-nsfw__cover", "aria-label": p.label || "NSFW", onClick: p.onReveal }, h(Icon, { name: "eye-off", size: 22 }), h("span", { lang: "en" }, "NSFW")));
  }
  function Switch(p) {
    return h("button", { type: "button", role: "switch", className: cx("sui-switch", p.checked && "sui-switch--on"), "aria-checked": !!p.checked, "aria-label": p.label, disabled: p.disabled, onClick: function () { p.onChange && p.onChange(!p.checked); } }, h("span", { className: "sui-switch__knob" }));
  }
  function TextField(p) {
    var tag = p.multiline ? "textarea" : "input";
    return h("label", { className: cx("sui-field", p.error && "sui-field--error") },
      h("span", { className: "sui-field__top" }, h("span", null, p.label), p.hint ? h("span", null, p.hint) : null),
      h(tag, { className: "sui-field__input", value: p.value, defaultValue: p.defaultValue, placeholder: p.placeholder, rows: p.multiline ? 3 : undefined, onChange: p.onChange, "aria-invalid": p.error ? true : undefined, dir: "auto" }),
      p.error ? h("span", { className: "sui-field__error", role: "alert" }, p.error) : null);
  }
  function MessageMeta(p) {
    var names = { sending: "发送中", sent: "已送达", read: "已读", failed: "发送失败" };
    return h("span", { className: "sui-msgmeta" }, p.time, p.status ? h(Icon, { name: p.status, size: p.status === "sent" || p.status === "read" ? 16 : 14, strong: true, label: (p.labels && p.labels[p.status]) || names[p.status] }) : null);
  }
  function Composer(p) {
    var typed = !!(p.value || p.defaultValue);
    return h("div", { className: "sui-composer" },
      h("button", { type: "button", className: "sui-composer__add", "aria-label": p.addLabel || "更多", onClick: p.onAdd }, h(Icon, { name: "add", size: 20 })),
      h("label", { className: "sui-composer__box" },
        h("input", { value: p.value, defaultValue: p.defaultValue, placeholder: p.placeholder, onChange: p.onChange, "aria-label": p.placeholder, dir: "auto" }),
        typed ? h("button", { type: "button", className: "sui-composer__send", "aria-label": p.sendLabel || "发送", onClick: p.onSend }, h(Icon, { name: "send", size: 18, strong: true }))
              : h("button", { type: "button", className: "sui-composer__mic", "aria-label": p.micLabel || "语音消息", onClick: p.onMic }, h(Icon, { name: "mic", size: 20 }))));
  }
  function Sheet(p) {
    return h("div", { className: "sui-sheet", role: "dialog", "aria-label": p.label || p.title },
      h("div", { className: "sui-sheet__grab", "aria-hidden": true }),
      p.title ? h("div", { className: "sui-sheet__title" }, p.title) : null, p.children);
  }
  function MenuRow(p) {
    return h("button", { type: "button", className: "sui-menurow", onClick: p.onClick },
      h("span", { className: "sui-menurow__text" }, h("span", null, p.children), p.description ? h("span", { className: "sui-menurow__desc" }, p.description) : null), p.trailing || null);
  }
  function Dialog(p) {
    return h("div", { className: "sui-dialog", role: "alertdialog", "aria-label": p.title },
      h("div", { className: "sui-dialog__title" }, p.title), p.text ? h("div", { className: "sui-dialog__text" }, p.text) : null,
      h("div", { className: "sui-dialog__actions" }, p.children));
  }
  function Skeleton(p) {
    var w = p.width == null ? "100%" : p.width, ht = p.height || 12;
    return h("span", { className: cx("sui-skel", p.circle && "sui-skel--circle"), "aria-hidden": true, style: { width: p.circle ? ht : w, height: ht } });
  }
  function EmptyState(p) {
    return h("div", { className: "sui-empty" }, p.icon ? h(Icon, { name: p.icon, size: 32 }) : null,
      h("div", { className: "sui-empty__title" }, p.title), p.text ? h("div", { className: "sui-empty__text" }, p.text) : null, p.children);
  }
  function Points(p) {
    return h("span", { className: "sui-points" }, h(Icon, { name: "points", size: p.size || 16, label: p.label || "积分" }), h("span", null, p.sign || "", p.value));
  }
  window.SocialUI = { Icon: Icon, Button: Button, IconButton: IconButton, Chip: Chip, AiTag: AiTag, VerifiedBadge: VerifiedBadge, Avatar: Avatar, NameLine: NameLine, CreatorLine: CreatorLine, UnreadBadge: UnreadBadge, SearchField: SearchField, Tabs: Tabs, BottomNav: BottomNav, MessageBubble: MessageBubble, NsfwMask: NsfwMask, Switch: Switch, TextField: TextField, MessageMeta: MessageMeta, Composer: Composer, Sheet: Sheet, MenuRow: MenuRow, Dialog: Dialog, Skeleton: Skeleton, EmptyState: EmptyState, Points: Points, iconNames: Object.keys(PATHS) };
})();
