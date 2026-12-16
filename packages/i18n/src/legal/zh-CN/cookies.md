<!-- DRAFT for legal review. Not legal advice and not yet approved by counsel. Values in {{double braces}} are filled from admin config (legal.*) or other config at display time. -->
---
version: 2026-12-15
---

# Cookie 与本地存储说明

生效日期：{{effective_date}}

## 1. 本说明的范围

本说明介绍 {{service}} 在你的浏览器中存储哪些内容以及原因，是对[隐私政策](/legal/privacy)的补充。我们只使用本服务正常运行所必需的存储，不使用广告 Cookie 或第三方追踪 Cookie。

## 2. Cookie

我们只设置一个 Cookie：

- **登录 Cookie**：让你保持登录状态。它保存一个随机令牌，只能由我们的服务器读取（页面脚本无法读取），并且只会发送到本站的登录相关路径。它在你退出登录时失效，最长保留至登录后 60 天。

使用管理后台的工作人员会获得一个类似的后台 Cookie。

## 3. 设备上的存储

应用还会在浏览器的本地存储（local storage）和会话存储（session storage）中保存少量数据：

- 你的语言和主题（浅色或深色）；
- 你关闭过的公告；
- 如果你运营角色，你当前切换到的账号；
- 来自邀请链接的邀请码，保存到你完成注册为止；
- 登录过程中的临时数据（Google 登录的安全校验值和登录后要返回的页面），登录完成后即删除；
- 一个技术标记，确保你在修改后能立即看到自己的最新更改。

## 4. 离线使用与推送通知

当你把本服务作为应用安装，或使用支持的浏览器时，Service Worker 会缓存应用文件和首页，使应用加载更快并能在离线时打开。如果你开启推送通知，浏览器会创建一个推送订阅，我们将其保存在服务器上，用于向你发送通知。

## 5. 第三方

- 使用 Google 登录时，你使用的是 Google 的页面，受 Google 自己的 Cookie 政策约束。
- 申请邮箱登录验证码时，页面会运行 Cloudflare Turnstile 人机验证，以防止自动化滥用。
- 付款和提现设置在 Stripe 的页面上完成，受 Stripe 自己的 Cookie 政策约束。

## 6. 你的选择

由于这些存储是本服务正常运行所必需的，我们不会就此征求同意。你可以随时在浏览器设置中清除它们；清除后你会退出登录，设备上的偏好也会被重置。你可以在设置或浏览器中关闭推送通知。

## 7. 联系我们

如有问题：{{contact_email}}。
