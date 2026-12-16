// Crabstack (dsh-palm) 落地页与 README 展示资产生成器
//
// 依赖：sharp（工作区已安装）
// 运行：node scripts/build-site-assets.mjs

import { mkdir, copyFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const site = path.join(root, 'site/assets');
const petsOut = path.join(site, 'pets');

const SPRITE_STATES = ['idle', 'thinking', 'working', 'attention', 'juggling', 'sleeping', 'react-tickle'];
const XIAOJI_STATES = ['idle', 'thinking', 'working', 'juggling', 'sleeping', 'success', 'sweeping', 'error'];

const FONT = `'PingFang SC','Noto Sans SC','Microsoft YaHei',system-ui,-apple-system,sans-serif`;
const MONO = `ui-monospace,SFMono-Regular,Menlo,Consolas,monospace`;

async function loadDataUriPng(absPath, resizeWidth) {
  const buf = await sharp(absPath)
    .resize(resizeWidth, resizeWidth, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
  return `data:image/png;base64,${buf.toString('base64')}`;
}

function roundedIconMarkup(id, x, y, size, iconUri, dark) {
  const r = Math.round(size * 0.22);
  const stroke = dark ? '#4F89D4' : '#BFD4EE';
  return `<g transform="translate(${x} ${y})">
    <defs>
      <clipPath id="${id}"><rect width="${size}" height="${size}" rx="${r}"/></clipPath>
    </defs>
    <rect width="${size}" height="${size}" rx="${r}" fill="#F7F3EA"/>
    <image href="${iconUri}" width="${size}" height="${size}" clip-path="url(#${id})" preserveAspectRatio="xMidYMid slice"/>
    <rect width="${size}" height="${size}" rx="${r}" fill="none" stroke="${stroke}" stroke-opacity=".55" stroke-width="2"/>
  </g>`;
}

function faviconSvg(iconUri) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <clipPath id="favClip"><rect width="512" height="512" rx="112"/></clipPath>
  </defs>
  <rect width="512" height="512" rx="112" fill="#F7F3EA"/>
  <image href="${iconUri}" width="512" height="512" clip-path="url(#favClip)" preserveAspectRatio="xMidYMid slice"/>
</svg>`;
}

function heroSvg(lang, dark, iconUri, xiaojiUri) {
  const zh = lang === 'zh';
  const bg1 = dark ? '#0C1728' : '#F4FAFF';
  const bg2 = dark ? '#08101C' : '#E3F2FD';
  const sea1 = dark ? '#113054' : '#CBEBFF';
  const sea2 = dark ? '#0B203A' : '#8AD4F5';
  const ink = dark ? '#F1F6FF' : '#102138';
  const dim = dark ? '#A4B9D6' : '#435C7A';
  const faint = dark ? '#7590B3' : '#6A83A3';
  const line = dark ? '#223754' : '#CFE2F5';
  const chipBg = dark ? '#122238' : '#FFFFFF';
  const chipLine = dark ? '#2A476E' : '#C9DDF3';
  const chipInk = dark ? '#9FD3FF' : '#1C62A8';
  const phoneBgTop = dark ? '#0E1B2C' : '#F2FAFF';
  const phoneBgBot = dark ? '#0F2A44' : '#BFE7FA';
  const panel = dark ? '#142338' : '#FFFFFF';
  const phoneInk = dark ? '#EAF2FF' : '#12233B';
  const phoneDim = dark ? '#99B0CE' : '#506784';
  const userBubble = dark ? '#1A3558' : '#DCEEFF';

  const title = 'Crabstack';
  const titleSub = 'DSH PALM · ANDROID';
  const tagline = zh ? '把 AI 工作台装进口袋' : 'Your pocket AI workspace on Android';
  const sub = zh
    ? '基于 DeepSeek Harness · 长期记忆自动收集 · MCP 连接器 · 本地运行环境按需就绪'
    : 'Built on DeepSeek Harness · Auto Long-Term Memory · MCP Connectors · On-Demand Linux';
  const chips = zh
    ? ['Android arm64', 'V4.1-Flash-1214', 'MCP + 长期记忆', 'AGPL-3.0']
    : ['Android arm64', 'V4.1-Flash-1214', 'MCP + Memory', 'AGPL-3.0'];
  const chipWidths = zh ? [116, 126, 122, 82] : [116, 126, 118, 82];

  let chipX = 76;
  const chipMarkup = chips
    .map((label, idx) => {
      const w = chipWidths[idx];
      const out = `<g transform="translate(${chipX} 296)">
      <rect width="${w}" height="28" rx="14" fill="${chipBg}" stroke="${chipLine}"/>
      <text x="${w / 2}" y="18.5" text-anchor="middle" fill="${chipInk}" font-family="${FONT}" font-size="11.5" font-weight="550">${label}</text>
    </g>`;
      chipX += w + 8;
      return out;
    })
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="368" viewBox="0 0 1200 368" role="img" aria-labelledby="t d">
  <title id="t">${zh ? 'Crabstack · dsh-palm — 把 AI 工作台装进口袋' : 'Crabstack · dsh-palm — Your pocket AI workspace on Android'}</title>
  <desc id="d">${sub}</desc>
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg1}"/><stop offset="1" stop-color="${bg2}"/></linearGradient>
    <linearGradient id="seaWave" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sea1}" stop-opacity=".0"/><stop offset="1" stop-color="${sea2}" stop-opacity="${dark ? '.55' : '.68'}"/></linearGradient>
    <linearGradient id="phoneSea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${phoneBgTop}"/><stop offset=".68" stop-color="${phoneBgTop}"/><stop offset="1" stop-color="${phoneBgBot}"/></linearGradient>
    <pattern id="grid" width="38" height="38" patternUnits="userSpaceOnUse"><path d="M38 0H0V38" fill="none" stroke="#5A9AD8" stroke-opacity="${dark ? '.07' : '.09'}"/></pattern>
    <radialGradient id="glow" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#38A3E8" stop-opacity="${dark ? '.42' : '.28'}"/><stop offset="1" stop-color="#38A3E8" stop-opacity="0"/></radialGradient>
    <linearGradient id="frame" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#354B6B"/><stop offset="1" stop-color="#111A29"/></linearGradient>
  </defs>

  <rect width="1200" height="368" rx="30" fill="url(#bg)"/>
  <rect width="1200" height="368" rx="30" fill="url(#grid)"/>
  <path d="M0 286 Q 280 250, 560 284 T 1200 268 L 1200 368 L 0 368 Z" fill="url(#seaWave)"/>
  <circle cx="1040" cy="40" r="240" fill="url(#glow)"/>
  <circle cx="780" cy="360" r="180" fill="url(#glow)" opacity=".55"/>

  ${roundedIconMarkup('heroIc', 76, 52, 88, iconUri, dark)}

  <text x="184" y="106" fill="${ink}" font-family="${FONT}" font-size="50" font-weight="750" letter-spacing="0.5">${title}</text>
  <text x="186" y="132" fill="${faint}" font-family="${MONO}" font-size="13" letter-spacing="4">${titleSub}</text>

  <text x="76" y="206" fill="${ink}" font-family="${FONT}" font-size="${zh ? 30 : 27}" font-weight="650">${tagline}</text>
  <text x="78" y="246" fill="${dim}" font-family="${FONT}" font-size="${zh ? 14.5 : 13.5}">${sub}</text>

  ${chipMarkup}

  <!-- 小寄寄桌宠点缀 -->
  <g transform="translate(808 208)">
    <ellipse cx="52" cy="112" rx="40" ry="7" fill="#0B223D" opacity="${dark ? '.42' : '.16'}"/>
    <image href="${xiaojiUri}" x="0" y="0" width="106" height="106" preserveAspectRatio="xMidYMid meet"/>
    <rect x="-12" y="-26" width="126" height="24" rx="12" fill="${chipBg}" stroke="${chipLine}"/>
    <text x="51" y="-10" text-anchor="middle" fill="${chipInk}" font-family="${FONT}" font-size="10.5" font-weight="600">${zh ? '小寄寄 · 陪你干活' : 'Xiaoji · Companion'}</text>
  </g>

  <!-- 手机界面预览（碧海晴空主题） -->
  <g>
    <rect x="938" y="18" width="212" height="332" rx="34" fill="url(#frame)"/>
    <rect x="944" y="24" width="200" height="320" rx="29" fill="url(#phoneSea)"/>
    <rect x="1008" y="30" width="72" height="7" rx="3.5" fill="#0A1220"/>

    <g transform="translate(958 48)">
      <text x="0" y="13" fill="${phoneInk}" font-family="${FONT}" font-size="10.5" font-weight="700">${zh ? '周报与文档协作' : 'Weekly Docs &amp; MCP'}</text>
      <text x="0" y="26" fill="${phoneDim}" font-family="${MONO}" font-size="7.8">V4.1-Flash-1214 · Low</text>
      <rect x="116" y="15" width="56" height="15" rx="7.5" fill="${dark ? '#17314E' : '#FFFFFF'}" stroke="${line}"/>
      <text x="144" y="25.5" text-anchor="middle" fill="${chipInk}" font-family="${MONO}" font-size="7.5">194 tok/s</text>
    </g>

    <!-- 图片气泡缩略图 + 正文 -->
    <g transform="translate(1038 86)">
      <rect x="0" y="0" width="44" height="34" rx="8" fill="#59B2E8"/>
      <circle cx="14" cy="12" r="5" fill="#FFF2B8"/>
      <path d="M4 28 L16 17 L26 25 L34 19 L40 28 Z" fill="#1D6FA8"/>
      <rect x="48" y="0" width="44" height="34" rx="8" fill="#3B8AC4"/>
      <path d="M52 28 L64 14 L76 23 L88 15 L88 28 Z" fill="#0F4D7A"/>
    </g>
    <g transform="translate(988 125)">
      <rect width="142" height="24" rx="11" fill="${userBubble}"/>
      <text x="10" y="15" fill="${phoneInk}" font-family="${FONT}" font-size="8.2">${zh ? '整理图里的要点并写入腾讯文档' : 'Summarize &amp; write to Docs'}</text>
    </g>

    <!-- 精简 MCP 审批卡 -->
    <g transform="translate(958 158)">
      <rect width="172" height="84" rx="13" fill="${panel}" stroke="${line}"/>
      <text x="10" y="16" fill="${phoneInk}" font-family="${FONT}" font-size="8.5" font-weight="700">${zh ? '外部 MCP：腾讯文档' : 'MCP · Tencent Docs'}</text>
      <rect x="130" y="6" width="32" height="14" rx="7" fill="${dark ? '#382B14' : '#FFF1D6'}"/>
      <text x="146" y="15.5" text-anchor="middle" fill="${dark ? '#F5C469' : '#A66300'}" font-family="${FONT}" font-size="7">${zh ? '需确认' : 'Review'}</text>
      <rect x="10" y="24" width="152" height="16" rx="6" fill="${dark ? '#0F1C2E' : '#F2F7FC'}"/>
      <text x="16" y="34.5" fill="${phoneDim}" font-family="${MONO}" font-size="7">create_smartcanvas_by_mdx</text>
      <text x="10" y="51" fill="${phoneDim}" font-family="${FONT}" font-size="7.5">${zh ? '标题：原著 vs 电影对照笔记 · 查看参数 ▾' : 'Title: Notes · View params ▾'}</text>
      <rect x="10" y="60" width="68" height="16" rx="8" fill="none" stroke="${line}"/>
      <text x="44" y="70.5" text-anchor="middle" fill="${phoneDim}" font-family="${FONT}" font-size="7.8">${zh ? '拒绝' : 'Reject'}</text>
      <rect x="84" y="60" width="78" height="16" rx="8" fill="#2178C8"/>
      <text x="123" y="70.5" text-anchor="middle" fill="#FFFFFF" font-family="${FONT}" font-size="7.8" font-weight="600">${zh ? '批准' : 'Approve'}</text>
    </g>

    <!-- 记忆 & 产物提示条 -->
    <g transform="translate(958 250)">
      <rect width="172" height="44" rx="12" fill="${panel}" fill-opacity=".92" stroke="${line}"/>
      <circle cx="14" cy="15" r="3.5" fill="#1F9D63"/>
      <text x="24" y="18" fill="${phoneInk}" font-family="${FONT}" font-size="8" font-weight="600">${zh ? '文档已生成 · 支持 App 内预览' : 'Ready · In-app HTML/Doc preview'}</text>
      <text x="12" y="34" fill="${phoneDim}" font-family="${FONT}" font-size="7.3">${zh ? '✦ 已自动整理本次偏好至长期记忆' : '✦ Auto-saved preferences to memory'}</text>
    </g>

    <!-- 底部输入栏 -->
    <g transform="translate(958 304)">
      <rect width="172" height="28" rx="14" fill="${panel}" fill-opacity=".92" stroke="${line}"/>
      <circle cx="15" cy="14" r="8" fill="none" stroke="#2178C8" opacity=".45"/>
      <text x="29" y="17" fill="${phoneDim}" font-family="${FONT}" font-size="8">${zh ? '给 Crabstack 发消息…' : 'Message Crabstack…'}</text>
      <circle cx="157" cy="14" r="9" fill="#2178C8"/>
      <path d="M157 18v-8m-3 3 3-3 3 3" fill="none" stroke="#FFFFFF" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>
    </g>
  </g>
</svg>`;
}

/** 展示图 1：三联核心界面展示（碧海晴空对话 + 精简审批卡 + 图片气泡与 HTML 预览） */
function showcaseChat(dark, xiaojiUri) {
  const bg1 = dark ? '#0B1524' : '#F3F9FF';
  const bg2 = dark ? '#070E18' : '#E5F2FD';
  const panel = dark ? '#132236' : '#FFFFFF';
  const subPanel = dark ? '#0D1827' : '#F4F8FD';
  const seaBot = dark ? '#0E2C47' : '#BFE7FB';
  const ink = dark ? '#EEF5FF' : '#112238';
  const dim = dark ? '#9CB2CF' : '#4C6584';
  const faint = dark ? '#6F88AA' : '#738BA8';
  const line = dark ? '#223855' : '#D2E4F5';
  const accent = '#2178C8';
  const userBubble = dark ? '#1A365A' : '#DCEEFF';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="450" viewBox="0 0 1200 450" role="img" aria-labelledby="t d">
  <title id="t">Crabstack Core Experience: Seaside UI, Compact MCP Approval &amp; Visual Bubbles</title>
  <desc id="d">Three real v0.2.36 screens: Seaside shader chat with V4.1-Flash-1214 and Xiaoji, compact MCP approval card, and image thumbnail bubbles with in-app HTML preview.</desc>
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg1}"/><stop offset="1" stop-color="${bg2}"/></linearGradient>
    <linearGradient id="seaCard" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${subPanel}"/><stop offset=".65" stop-color="${subPanel}"/><stop offset="1" stop-color="${seaBot}"/></linearGradient>
    <pattern id="grid" width="36" height="36" patternUnits="userSpaceOnUse"><path d="M36 0H0V36" fill="none" stroke="#5A9AD8" stroke-opacity="${dark ? '.06' : '.08'}"/></pattern>
  </defs>

  <rect width="1200" height="450" rx="28" fill="url(#bg)"/>
  <rect width="1200" height="450" rx="28" fill="url(#grid)"/>

  <!-- 屏 1：碧海晴空对话 + 插话独立分段 -->
  <g transform="translate(46 34)">
    <rect width="346" height="382" rx="24" fill="${panel}" stroke="${line}"/>
    <rect x="14" y="14" width="318" height="296" rx="18" fill="url(#seaCard)" stroke="${line}"/>
    <g transform="translate(28 32)">
      <text x="0" y="12" fill="${ink}" font-family="${FONT}" font-size="12" font-weight="700">实时流式 · 插话独立分段</text>
      <text x="0" y="28" fill="${faint}" font-family="${MONO}" font-size="9.5">V4.1-Flash-1214 · 194 tok/s · 120Hz</text>
    </g>
    <g transform="translate(154 74)">
      <rect width="164" height="28" rx="12" fill="${userBubble}"/>
      <text x="12" y="18" fill="${ink}" font-family="${FONT}" font-size="10">帮我写一份产品发布计划</text>
    </g>
    <g transform="translate(28 110)">
      <rect width="234" height="44" rx="12" fill="${panel}" stroke="${line}"/>
      <text x="12" y="18" fill="${dim}" font-family="${FONT}" font-size="9.5">好的，先整理核心里程碑与排期…</text>
      <rect x="12" y="26" width="54" height="12" rx="6" fill="${dark ? '#233146' : '#EDF2F8'}"/>
      <text x="39" y="34.5" text-anchor="middle" fill="${faint}" font-family="${FONT}" font-size="8">已中断</text>
    </g>
    <g transform="translate(132 162)">
      <rect width="186" height="28" rx="12" fill="${userBubble}"/>
      <text x="12" y="18" fill="${ink}" font-family="${FONT}" font-size="10">插话：重点突出移动端和离线语音</text>
    </g>
    <g transform="translate(28 198)">
      <rect width="254" height="58" rx="12" fill="${panel}" stroke="${line}"/>
      <text x="12" y="19" fill="${ink}" font-family="${FONT}" font-size="10" font-weight="600">收到，已调整为移动端专项方案：</text>
      <text x="12" y="36" fill="${dim}" font-family="${FONT}" font-size="9.5">1. 离线语音长按输入 + 实时波形</text>
      <text x="12" y="50" fill="${dim}" font-family="${FONT}" font-size="9.5">2. 独立守护进程后台不断流</text>
    </g>
    <image href="${xiaojiUri}" x="262" y="236" width="60" height="60" preserveAspectRatio="xMidYMid meet"/>
    <text x="24" y="342" fill="${ink}" font-family="${FONT}" font-size="14" font-weight="700">碧海晴空 · 丝滑流式与插话</text>
    <text x="24" y="364" fill="${dim}" font-family="${FONT}" font-size="11.5">AGSL 海浪背景 · 插话气泡不丢失、新旧回答独立分段</text>
  </g>

  <!-- 屏 2：精简 MCP 审批卡 + 折叠参数 -->
  <g transform="translate(427 34)">
    <rect width="346" height="382" rx="24" fill="${panel}" stroke="${line}"/>
    <rect x="14" y="14" width="318" height="296" rx="18" fill="url(#seaCard)" stroke="${line}"/>
    <g transform="translate(28 34)">
      <circle cx="8" cy="8" r="5" fill="#1F9D63"/>
      <text x="20" y="12" fill="${dim}" font-family="${MONO}" font-size="9.5">deepseek_web_search · 完成</text>
      <circle cx="8" cy="28" r="5" fill="${accent}"/>
      <text x="20" y="32" fill="${dim}" font-family="${MONO}" font-size="9.5">mcp_call_tool · 等待确认</text>
    </g>
    <g transform="translate(28 82)">
      <rect width="290" height="198" rx="16" fill="${panel}" stroke="${line}"/>
      <text x="16" y="26" fill="${ink}" font-family="${FONT}" font-size="12.5" font-weight="700">外部 MCP：腾讯文档</text>
      <rect x="224" y="12" width="50" height="20" rx="10" fill="${dark ? '#382B14' : '#FFF1D6'}"/>
      <text x="249" y="25.5" text-anchor="middle" fill="${dark ? '#F5C469' : '#A66300'}" font-family="${FONT}" font-size="9.5" font-weight="600">需确认</text>
      <rect x="16" y="42" width="258" height="28" rx="9" fill="${subPanel}" stroke="${line}"/>
      <text x="26" y="60" fill="${dim}" font-family="${MONO}" font-size="9.5">腾讯文档 → create_smartcanvas_by_mdx</text>
      <text x="16" y="92" fill="${dim}" font-family="${FONT}" font-size="10.5">将在「腾讯文档」执行创建文档</text>
      <text x="16" y="110" fill="${dim}" font-family="${FONT}" font-size="10.5">· 标题：《悲惨世界》原著 vs 电影对照笔记</text>
      <text x="16" y="132" fill="${accent}" font-family="${FONT}" font-size="10" font-weight="600">查看参数详情 ▾</text>
      <rect x="16" y="150" width="114" height="32" rx="12" fill="none" stroke="${line}"/>
      <text x="73" y="170" text-anchor="middle" fill="${ink}" font-family="${FONT}" font-size="11.5" font-weight="600">拒绝</text>
      <rect x="140" y="150" width="134" height="32" rx="12" fill="${accent}"/>
      <text x="207" y="170" text-anchor="middle" fill="#FFFFFF" font-family="${FONT}" font-size="11.5" font-weight="600">批准</text>
    </g>
    <text x="24" y="342" fill="${ink}" font-family="${FONT}" font-size="14" font-weight="700">精简审批卡 · 外部 MCP 安全护栏</text>
    <text x="24" y="364" fill="${dim}" font-family="${FONT}" font-size="11.5">只读自动放行，写入展示核心摘要，详细参数默认折叠</text>
  </g>

  <!-- 屏 3：图片缩略图气泡 + App 内预览 -->
  <g transform="translate(808 34)">
    <rect width="346" height="382" rx="24" fill="${panel}" stroke="${line}"/>
    <rect x="14" y="14" width="318" height="296" rx="18" fill="url(#seaCard)" stroke="${line}"/>
    <!-- 两张圆角缩略图 -->
    <g transform="translate(132 32)">
      <rect x="0" y="0" width="88" height="72" rx="12" fill="#4BA7E3"/>
      <circle cx="26" cy="24" r="9" fill="#FFF3BD"/>
      <path d="M6 62 L30 36 L52 54 L70 38 L84 62 Z" fill="#1C6BA6"/>
      <rect x="96" y="0" width="88" height="72" rx="12" fill="#2F80B9"/>
      <rect x="112" y="14" width="56" height="44" rx="6" fill="#E9F5FF" opacity=".9"/>
      <rect x="120" y="24" width="36" height="5" rx="2.5" fill="#2178C8"/>
      <rect x="120" y="35" width="28" height="5" rx="2.5" fill="#88BBE6"/>
    </g>
    <g transform="translate(154 112)">
      <rect width="162" height="28" rx="12" fill="${userBubble}"/>
      <text x="12" y="18" fill="${ink}" font-family="${FONT}" font-size="10">识别图里规则做成 HTML 卡片</text>
    </g>
    <!-- App 内 HTML 预览卡 -->
    <g transform="translate(28 150)">
      <rect width="290" height="142" rx="14" fill="${panel}" stroke="${line}"/>
      <rect x="14" y="14" width="52" height="20" rx="6" fill="${dark ? '#173756' : '#E2F1FF'}"/>
      <text x="40" y="27.5" text-anchor="middle" fill="${accent}" font-family="${MONO}" font-size="9.5" font-weight="700">HTML</text>
      <text x="74" y="28" fill="${ink}" font-family="${FONT}" font-size="11.5" font-weight="650">北京麻将规则卡.html</text>
      <rect x="14" y="44" width="262" height="54" rx="10" fill="${subPanel}" stroke="${line}"/>
      <text x="26" y="64" fill="${ink}" font-family="${FONT}" font-size="10" font-weight="600">✦ App 内置 WebView 直接渲染交互页面</text>
      <text x="26" y="83" fill="${dim}" font-family="${FONT}" font-size="9.5">同步支持图片缩放灯箱 · Markdown · 代码 · 表格</text>
      <rect x="14" y="106" width="82" height="24" rx="10" fill="${accent}"/>
      <text x="55" y="121.5" text-anchor="middle" fill="#FFFFFF" font-family="${FONT}" font-size="10" font-weight="600">应用内查看</text>
      <rect x="104" y="106" width="76" height="24" rx="10" fill="none" stroke="${line}"/>
      <text x="142" y="121.5" text-anchor="middle" fill="${dim}" font-family="${FONT}" font-size="10">系统分享</text>
    </g>
    <text x="24" y="342" fill="${ink}" font-family="${FONT}" font-size="14" font-weight="700">视觉缩略图 · App 内全格式预览</text>
    <text x="24" y="364" fill="${dim}" font-family="${FONT}" font-size="11.5">图片直连视觉理解、点击灯箱缩放，HTML / 文档一键打开</text>
  </g>
</svg>`;
}

/** 展示图 2：长期记忆 + MCP 生态 + 个人技能 */
function showcaseMemory(dark) {
  const bg1 = dark ? '#0B1524' : '#F3F9FF';
  const bg2 = dark ? '#070E18' : '#E6F2FD';
  const panel = dark ? '#132236' : '#FFFFFF';
  const sub = dark ? '#0D1827' : '#F4F8FD';
  const ink = dark ? '#EEF5FF' : '#112238';
  const dim = dark ? '#9CB2CF' : '#4C6584';
  const faint = dark ? '#6F88AA' : '#738BA8';
  const line = dark ? '#223855' : '#D2E4F5';
  const accent = '#2178C8';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="420" viewBox="0 0 1200 420" role="img" aria-labelledby="t d">
  <title id="t">Auto Long-Term Memory, MCP Connectors &amp; Personal Skills</title>
  <desc id="d">Per-session automatic MEMORY.md collection, 360K long-session rolling compaction, remote MCP connectors and personal skills.</desc>
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg1}"/><stop offset="1" stop-color="${bg2}"/></linearGradient>
    <pattern id="grid" width="38" height="38" patternUnits="userSpaceOnUse"><path d="M38 0H0V38" fill="none" stroke="#5A9AD8" stroke-opacity="${dark ? '.06' : '.08'}"/></pattern>
  </defs>
  <rect width="1200" height="420" rx="28" fill="url(#bg)"/>
  <rect width="1200" height="420" rx="28" fill="url(#grid)"/>

  <!-- 左侧：个人长期记忆 MEMORY.md -->
  <g transform="translate(52 40)">
    <rect width="530" height="340" rx="24" fill="${panel}" stroke="${line}"/>
    <rect x="26" y="26" width="124" height="26" rx="13" fill="${accent}"/>
    <text x="88" y="43" text-anchor="middle" fill="#FFFFFF" font-family="${FONT}" font-size="11" font-weight="650">AUTO MEMORY</text>
    <text x="26" y="92" fill="${ink}" font-family="${FONT}" font-size="24" font-weight="700">每个会话自动收集长期记忆</text>
    <text x="26" y="118" fill="${dim}" font-family="${FONT}" font-size="12.5">对话结束后自动提炼偏好、项目与输出口径写入 /workspace/MEMORY.md</text>

    <g transform="translate(26 142)">
      <rect width="478" height="48" rx="12" fill="${sub}" stroke="${line}"/>
      <rect x="14" y="14" width="60" height="20" rx="8" fill="${dark ? '#173654' : '#DCEEFF'}"/>
      <text x="44" y="28" text-anchor="middle" fill="${accent}" font-family="${FONT}" font-size="10" font-weight="600">写作口径</text>
      <text x="86" y="28" fill="${ink}" font-family="${FONT}" font-size="11.5">周报按「结论 - 进展 - 风险」结构输出，不写客套话</text>
    </g>
    <g transform="translate(26 200)">
      <rect width="478" height="48" rx="12" fill="${sub}" stroke="${line}"/>
      <rect x="14" y="14" width="60" height="20" rx="8" fill="${dark ? '#15382B' : '#DCF5E8'}"/>
      <text x="44" y="28" text-anchor="middle" fill="#188754" font-family="${FONT}" font-size="10" font-weight="600">项目背景</text>
      <text x="86" y="28" fill="${ink}" font-family="${FONT}" font-size="11.5">常驻 Android / TypeScript 项目，偏好给出可直接执行的命令</text>
    </g>
    <g transform="translate(26 264)">
      <rect width="478" height="48" rx="12" fill="${sub}" stroke="${line}"/>
      <text x="16" y="21" fill="${ink}" font-family="${FONT}" font-size="11.5" font-weight="650">单会话 360K 滚动压缩 · 越聊越稳不失忆</text>
      <text x="16" y="38" fill="${faint}" font-family="${MONO}" font-size="10">Tool Result Pruner (4 turns) + Incremental LLM Summary + System Prompt Injection</text>
    </g>
  </g>

  <!-- 右侧：MCP 连接器 + 个人技能 -->
  <g transform="translate(618 40)">
    <rect width="530" height="340" rx="24" fill="${panel}" stroke="${line}"/>
    <rect x="26" y="26" width="132" height="26" rx="13" fill="${dark ? '#2D2614' : '#FFF1D6'}"/>
    <text x="92" y="43" text-anchor="middle" fill="${dark ? '#F5C469' : '#9C5E00'}" font-family="${FONT}" font-size="11" font-weight="650">MCP &amp; SKILLS</text>
    <text x="26" y="92" fill="${ink}" font-family="${FONT}" font-size="24" font-weight="700">远程 MCP 连接器与个人技能</text>
    <text x="26" y="118" fill="${dim}" font-family="${FONT}" font-size="12.5">内置连接器市场一键接入，零截断智能路由数百工具</text>

    <g transform="translate(26 144)">
      <rect x="0" y="0" width="150" height="82" rx="14" fill="${sub}" stroke="${line}"/>
      <text x="16" y="28" fill="${ink}" font-family="${FONT}" font-size="13" font-weight="700">腾讯文档</text>
      <text x="16" y="48" fill="${faint}" font-family="${MONO}" font-size="9.5">251 MCP tools</text>
      <text x="16" y="68" fill="#1F9D63" font-family="${FONT}" font-size="10">● 已连接 · 智能路由</text>

      <rect x="164" y="0" width="150" height="82" rx="14" fill="${sub}" stroke="${line}"/>
      <text x="176" y="28" fill="${ink}" font-family="${FONT}" font-size="11.5" font-weight="700">Context7 / DeepWiki</text>
      <text x="176" y="48" fill="${faint}" font-family="${MONO}" font-size="9.5">Docs &amp; Repo AI</text>
      <text x="176" y="68" fill="${accent}" font-family="${FONT}" font-size="10">● 只读自动免审批</text>

      <rect x="328" y="0" width="150" height="82" rx="14" fill="${sub}" stroke="${line}"/>
      <text x="344" y="28" fill="${ink}" font-family="${FONT}" font-size="13" font-weight="700">Notion / GitHub</text>
      <text x="344" y="48" fill="${faint}" font-family="${MONO}" font-size="9.5">OAuth / Bearer</text>
      <text x="344" y="68" fill="${dim}" font-family="${FONT}" font-size="10">+ 自定义 SSE/HTTP</text>
    </g>

    <g transform="translate(26 244)">
      <rect width="478" height="68" rx="14" fill="${sub}" stroke="${line}"/>
      <text x="16" y="26" fill="${ink}" font-family="${FONT}" font-size="12.5" font-weight="650">个人技能（Skills） · 首页一键调用</text>
      <text x="16" y="48" fill="${dim}" font-family="${FONT}" font-size="11">将常用工作流沉淀为专属技能，独立系统指令下发、气泡界面保持清爽</text>
    </g>
  </g>
</svg>`;
}

/** 展示图 3：本地运行环境、Office 交付与离线语音 */
function showcaseOffice(dark) {
  const bg1 = dark ? '#0B1524' : '#F3F9FF';
  const bg2 = dark ? '#070E18' : '#E6F2FD';
  const panel = dark ? '#132236' : '#FFFFFF';
  const sub = dark ? '#0D1827' : '#F4F8FD';
  const ink = dark ? '#EEF5FF' : '#112238';
  const dim = dark ? '#9CB2CF' : '#4C6584';
  const faint = dark ? '#6F88AA' : '#738BA8';
  const line = dark ? '#223855' : '#D2E4F5';
  const codeBg = '#0A1220';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="420" viewBox="0 0 1200 420" role="img" aria-labelledby="t d">
  <title id="t">On-Demand Local Linux Runtime, Office Suite &amp; Offline Voice</title>
  <desc id="d">Seamless local runtime with Ubuntu 24.04 and Python 3.12, Word/Excel/PowerPoint/HTML creation and offline voice ASR + TTS.</desc>
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg1}"/><stop offset="1" stop-color="${bg2}"/></linearGradient>
    <pattern id="grid" width="38" height="38" patternUnits="userSpaceOnUse"><path d="M38 0H0V38" fill="none" stroke="#5A9AD8" stroke-opacity="${dark ? '.06' : '.08'}"/></pattern>
  </defs>
  <rect width="1200" height="420" rx="28" fill="url(#bg)"/>
  <rect width="1200" height="420" rx="28" fill="url(#grid)"/>

  <!-- 左：Office + HTML 文档交付 -->
  <g transform="translate(52 44)">
    <rect width="340" height="332" rx="22" fill="${panel}" stroke="${line}"/>
    <text x="24" y="42" fill="${ink}" font-family="${FONT}" font-size="18" font-weight="700">全格式文档手机直出</text>
    <text x="24" y="66" fill="${dim}" font-family="${FONT}" font-size="12">Word / Excel / PPT / HTML 手机生成并预览</text>

    <g transform="translate(24 92)">
      <rect width="292" height="54" rx="12" fill="${sub}" stroke="${line}"/>
      <rect x="12" y="15" width="48" height="24" rx="7" fill="#DCEEFF"/>
      <text x="36" y="31" text-anchor="middle" fill="#1C62A8" font-family="${MONO}" font-size="10" font-weight="700">DOCX</text>
      <text x="72" y="25" fill="${ink}" font-family="${FONT}" font-size="12" font-weight="600">季度总结与周报.docx</text>
      <text x="72" y="43" fill="${faint}" font-family="${MONO}" font-size="9.5">python-docx · 即时生成与分享</text>
    </g>
    <g transform="translate(24 156)">
      <rect width="292" height="54" rx="12" fill="${sub}" stroke="${line}"/>
      <rect x="12" y="15" width="48" height="24" rx="7" fill="#DCF5E8"/>
      <text x="36" y="31" text-anchor="middle" fill="#157A49" font-family="${MONO}" font-size="10" font-weight="700">XLSX</text>
      <text x="72" y="25" fill="${ink}" font-family="${FONT}" font-size="12" font-weight="600">费用明细与数据透视.xlsx</text>
      <text x="72" y="43" fill="${faint}" font-family="${MONO}" font-size="9.5">openpyxl · 公式与图表处理</text>
    </g>
    <g transform="translate(24 220)">
      <rect width="292" height="54" rx="12" fill="${sub}" stroke="${line}"/>
      <rect x="12" y="15" width="48" height="24" rx="7" fill="#FCE9DC"/>
      <text x="36" y="31" text-anchor="middle" fill="#A94F17" font-family="${MONO}" font-size="10" font-weight="700">PPTX</text>
      <text x="72" y="25" fill="${ink}" font-family="${FONT}" font-size="12" font-weight="600">汇报演示文稿.pptx + HTML</text>
      <text x="72" y="43" fill="${faint}" font-family="${MONO}" font-size="9.5">python-pptx · App 内直接预览</text>
    </g>
    <text x="24" y="308" fill="${faint}" font-family="${MONO}" font-size="10">SHARE · IN-APP VIEWER · /WORKSPACE</text>
  </g>

  <!-- 中：按需本地运行环境 -->
  <g transform="translate(422 44)">
    <rect width="370" height="332" rx="22" fill="${panel}" stroke="${line}"/>
    <text x="24" y="42" fill="${ink}" font-family="${FONT}" font-size="18" font-weight="700">按需本地运行环境</text>
    <text x="24" y="66" fill="${dim}" font-family="${FONT}" font-size="12">无需手动切模式，遇代码与脚本自动调度</text>

    <g transform="translate(24 92)">
      <rect width="322" height="176" rx="14" fill="${codeBg}"/>
      <circle cx="18" cy="18" r="4" fill="#FF5F56"/><circle cx="32" cy="18" r="4" fill="#FFBD2E"/><circle cx="46" cy="18" r="4" fill="#27C93F"/>
      <text x="64" y="21" fill="#7D95B8" font-family="${MONO}" font-size="9">Ubuntu 24.04 · Python 3.12 · Node 24</text>
      <text x="18" y="50" fill="#89B4FA" font-family="${MONO}" font-size="10.5">$ python3 analyze_sales.py</text>
      <text x="18" y="74" fill="#DCE8FF" font-family="${MONO}" font-size="10">Loaded 4,820 rows · 3 charts rendered</text>
      <text x="18" y="98" fill="#7EE787" font-family="${MONO}" font-size="10">✓ /workspace/out/report.xlsx</text>
      <text x="18" y="120" fill="#7EE787" font-family="${MONO}" font-size="10">✓ /workspace/out/deck.pptx</text>
      <text x="18" y="148" fill="#94A8C7" font-family="${MONO}" font-size="9.5">idle auto-reclaim · zero root / Termux</text>
    </g>

    <text x="24" y="304" fill="${dim}" font-family="${FONT}" font-size="11.5">无损 Zstandard 压缩打包 · arm64 仅 ~186 MB</text>
  </g>

  <!-- 右：离线语音 + 朗读 -->
  <g transform="translate(822 44)">
    <rect width="326" height="332" rx="22" fill="${panel}" stroke="${line}"/>
    <text x="24" y="42" fill="${ink}" font-family="${FONT}" font-size="18" font-weight="700">全链路语音交互</text>
    <text x="24" y="66" fill="${dim}" font-family="${FONT}" font-size="12">离线语音识别 + AI 自然语音朗读</text>

    <g transform="translate(24 98)">
      <rect width="278" height="92" rx="16" fill="${sub}" stroke="${line}"/>
      <text x="18" y="26" fill="${ink}" font-family="${FONT}" font-size="12" font-weight="600">长按说话 · 实时声纹波形</text>
      <g transform="translate(26 42)" fill="#2178C8">
        <rect x="0" y="12" width="6" height="14" rx="3"/><rect x="14" y="6" width="6" height="26" rx="3"/>
        <rect x="28" y="0" width="6" height="38" rx="3"/><rect x="42" y="8" width="6" height="22" rx="3"/>
        <rect x="56" y="2" width="6" height="34" rx="3"/><rect x="70" y="10" width="6" height="18" rx="3"/>
        <rect x="84" y="4" width="6" height="30" rx="3"/><rect x="98" y="12" width="6" height="14" rx="3"/>
        <rect x="112" y="6" width="6" height="26" rx="3"/><rect x="126" y="0" width="6" height="38" rx="3"/>
        <rect x="140" y="9" width="6" height="20" rx="3"/><rect x="154" y="4" width="6" height="30" rx="3"/>
        <rect x="168" y="11" width="6" height="16" rx="3"/><rect x="182" y="6" width="6" height="26" rx="3"/>
        <rect x="196" y="12" width="6" height="14" rx="3"/><rect x="210" y="9" width="6" height="20" rx="3"/>
      </g>
    </g>

    <g transform="translate(24 206)">
      <rect width="278" height="92" rx="16" fill="${sub}" stroke="${line}"/>
      <text x="18" y="28" fill="${ink}" font-family="${FONT}" font-size="12" font-weight="600">回复一键朗读 · 男/女音色</text>
      <text x="18" y="52" fill="${dim}" font-family="${FONT}" font-size="11">通勤解放双手，支持后台保活听回答</text>
      <rect x="18" y="64" width="124" height="18" rx="9" fill="${dark ? '#173654' : '#DCEEFF'}"/>
      <text x="80" y="76.5" text-anchor="middle" fill="#2178C8" font-family="${MONO}" font-size="9">SHERPA-ONNX LOCAL</text>
    </g>
  </g>
</svg>`;
}

/** 展示图 4：后台守护防断流 + 电脑宿主 + Vault 备份 */
function showcaseHosts(dark, iconUri, xiaojiUri) {
  const bg1 = dark ? '#0B1524' : '#F3F9FF';
  const bg2 = dark ? '#070E18' : '#E6F2FD';
  const panel = dark ? '#132236' : '#FFFFFF';
  const sub = dark ? '#0D1827' : '#F4F8FD';
  const ink = dark ? '#EEF5FF' : '#112238';
  const dim = dark ? '#9CB2CF' : '#4C6584';
  const faint = dark ? '#6F88AA' : '#738BA8';
  const line = dark ? '#223855' : '#D2E4F5';
  const accent = '#2178C8';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="400" viewBox="0 0 1200 400" role="img" aria-labelledby="t d">
  <title id="t">Background Daemon, Desktop LAN Host &amp; Full Vault Backup</title>
  <desc id="d">Independent background Node daemon immune to OEM freeze, LAN computer host discovery, and one-tap Vault ZIP backup including sessions, workspace and MEMORY.md.</desc>
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg1}"/><stop offset="1" stop-color="${bg2}"/></linearGradient>
    <pattern id="grid" width="38" height="38" patternUnits="userSpaceOnUse"><path d="M38 0H0V38" fill="none" stroke="#5A9AD8" stroke-opacity="${dark ? '.06' : '.08'}"/></pattern>
  </defs>
  <rect width="1200" height="400" rx="28" fill="url(#bg)"/>
  <rect width="1200" height="400" rx="28" fill="url(#grid)"/>

  <!-- 左：电脑宿主 -->
  <g transform="translate(64 96)">
    <rect width="270" height="196" rx="20" fill="${panel}" stroke="${line}"/>
    <rect x="20" y="20" width="230" height="104" rx="12" fill="#0A1220"/>
    <text x="34" y="48" fill="#7EE787" font-family="${MONO}" font-size="11">$ dsh web</text>
    <text x="34" y="72" fill="#9BB3D6" font-family="${MONO}" font-size="9.5">LAN · Mac mini / Linux / PC</text>
    <text x="34" y="96" fill="#5FA8EE" font-family="${MONO}" font-size="9.5">自动发现 · 断线重连 · 在电脑继续</text>
    <text x="20" y="152" fill="${ink}" font-family="${FONT}" font-size="14" font-weight="700">可选电脑宿主</text>
    <text x="20" y="174" fill="${dim}" font-family="${FONT}" font-size="11">同 Wi-Fi 一键接管重算力任务</text>
  </g>

  <!-- 中：手机本机中心 -->
  <g transform="translate(422 44)">
    <rect width="356" height="304" rx="28" fill="${panel}" stroke="${accent}" stroke-width="1.5"/>
    ${roundedIconMarkup('hostIc', 26, 26, 52, iconUri, dark)}
    <text x="92" y="48" fill="${ink}" font-family="${FONT}" font-size="20" font-weight="750">Crabstack 本机中心</text>
    <text x="92" y="70" fill="${faint}" font-family="${MONO}" font-size="10">INDEPENDENT DAEMON · :8789</text>

    <g transform="translate(26 98)">
      <rect width="304" height="52" rx="12" fill="${sub}" stroke="${line}"/>
      <circle cx="18" cy="26" r="5" fill="#1F9D63"/>
      <text x="32" y="22" fill="${ink}" font-family="${FONT}" font-size="12" font-weight="600">独立后台守护进程 · 防墓碑冻结</text>
      <text x="32" y="40" fill="${dim}" font-family="${FONT}" font-size="10">切后台 / 锁屏照常续写，回前台无缝衔接</text>
    </g>

    <g transform="translate(26 162)">
      <rect width="304" height="52" rx="12" fill="${sub}" stroke="${line}"/>
      <circle cx="18" cy="26" r="5" fill="${accent}"/>
      <text x="32" y="22" fill="${ink}" font-family="${FONT}" font-size="12" font-weight="600">桌面搜索栏 · 快捷磁贴 · 悬浮球</text>
      <text x="32" y="40" fill="${dim}" font-family="${FONT}" font-size="10">一键添加 4×1 搜索栏，随时唤醒提问</text>
    </g>

    <g transform="translate(26 226)">
      <rect width="304" height="52" rx="12" fill="${sub}" stroke="${line}"/>
      <circle cx="18" cy="26" r="5" fill="#D99026"/>
      <text x="32" y="22" fill="${ink}" font-family="${FONT}" font-size="12" font-weight="600">Vault .zip 全量备份与一键还原</text>
      <text x="32" y="40" fill="${dim}" font-family="${FONT}" font-size="10">会话、工作区文件与 MEMORY.md 完整打包带走</text>
    </g>
  </g>

  <!-- 右：三款桌宠陪跑 -->
  <g transform="translate(866 96)">
    <rect width="270" height="196" rx="20" fill="${panel}" stroke="${line}"/>
    <image href="${xiaojiUri}" x="24" y="24" width="96" height="96" preserveAspectRatio="xMidYMid meet"/>
    <text x="132" y="54" fill="${ink}" font-family="${FONT}" font-size="15" font-weight="700">小寄寄</text>
    <text x="132" y="76" fill="${dim}" font-family="${FONT}" font-size="11">+ Deepy &amp; 鲸娘</text>
    <rect x="132" y="90" width="110" height="22" rx="11" fill="${dark ? '#173654' : '#DCEEFF'}"/>
    <text x="187" y="104.5" text-anchor="middle" fill="${accent}" font-family="${MONO}" font-size="9.5">12-STATE PET</text>
    <text x="20" y="152" fill="${ink}" font-family="${FONT}" font-size="14" font-weight="700">桌宠与应用外悬浮球</text>
    <text x="20" y="174" fill="${dim}" font-family="${FONT}" font-size="11">思考、干活、等审批实时联动</text>
  </g>

  <g stroke="${dark ? '#385880' : '#A9C7E8'}" stroke-width="2" stroke-dasharray="5 6" fill="none">
    <path d="M334 194H422"/>
    <path d="M778 194H866"/>
  </g>
  <g fill="#1F9D63">
    <circle cx="378" cy="194" r="5"/><circle cx="822" cy="194" r="5"/>
  </g>
</svg>`;
}

/** 架构图 flow.svg（准确反映 v0.2.36 独立守护进程 + 按需本地运行环境 + MCP + 共享工作区） */
function flowSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1040" height="500" viewBox="0 0 1040 500" role="img" aria-labelledby="flowTitle flowDesc">
  <title id="flowTitle">Crabstack 技术架构</title>
  <desc id="flowDesc">React Native UI 只认协议：默认连接独立后台守护进程 dsh-light-daemon，按需自动调度 proot 本地运行环境，并可选连接局域网电脑宿主与远程 MCP 服务。</desc>
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#132238"/>
      <stop offset="1" stop-color="#0A1322"/>
    </linearGradient>
    <pattern id="grid" width="34" height="34" patternUnits="userSpaceOnUse">
      <path d="M34 0H0V34" fill="none" stroke="#6FA6E2" stroke-opacity=".08"/>
    </pattern>
    <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M0 0L10 5L0 10z" fill="#63A8EE"/>
    </marker>
    <marker id="arrowSoft" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M0 0L10 5L0 10z" fill="#466287"/>
    </marker>
  </defs>

  <rect width="1040" height="500" rx="30" fill="url(#bg)"/>
  <rect width="1040" height="500" rx="30" fill="url(#grid)"/>

  <text x="42" y="52" fill="#FFFFFF" font-family="${FONT}" font-size="24" font-weight="700">统一协议 · 后台防断流 · 按需本地环境</text>
  <text x="42" y="78" fill="#8FAAD0" font-family="${FONT}" font-size="13">UI 只认协议；日常对话直连独立守护进程，需要 Linux / Python 时自动无缝调度本地运行环境。</text>

  <g font-family="${FONT}">
    <!-- 顶层 UI -->
    <rect x="330" y="98" width="380" height="66" rx="16" fill="#152944" stroke="#3D87D4" stroke-width="1.5"/>
    <text x="520" y="125" text-anchor="middle" fill="#EDF5FF" font-size="17" font-weight="700">Crabstack App (React Native · 120Hz)</text>
    <text x="520" y="147" text-anchor="middle" fill="#8FB9E6" font-size="12">碧海晴空 AGSL 着色器 · App 内预览 · 离线语音 · 桌宠</text>

    <path d="M520 164V186M200 186H840" fill="none" stroke="#466287" stroke-width="1.5"/>
    <path d="M200 186V216" fill="none" stroke="#63A8EE" stroke-width="1.5" marker-end="url(#arrow)"/>
    <path d="M520 186V216" fill="none" stroke="#63A8EE" stroke-width="1.5" marker-end="url(#arrow)"/>
    <path d="M840 186V216" fill="none" stroke="#63A8EE" stroke-width="1.5" marker-end="url(#arrow)"/>

    <!-- 左：独立守护进程 -->
    <rect x="52" y="220" width="296" height="114" rx="16" fill="#142C4A" stroke="#3D87D4" stroke-width="1.5"/>
    <text x="72" y="248" fill="#EDF5FF" font-size="15.5" font-weight="700">独立后台守护进程 (:8789)</text>
    <text x="72" y="270" fill="#A5C3E6" font-size="11.5">dsh-light-daemon.cjs · 免疫 ROM 墓碑冻结</text>
    <text x="72" y="290" fill="#86A7CE" font-size="11">360K 滚动压缩 · 每会话自动收集 MEMORY.md</text>
    <rect x="72" y="302" width="74" height="22" rx="11" fill="#2178C8" fill-opacity=".35"/>
    <text x="109" y="317" text-anchor="middle" fill="#BFE0FF" font-size="10.5">默认秒开</text>
    <text x="156" y="317" fill="#7FA2C9" font-size="10.5">原生联网 · 视觉 · MCP</text>

    <!-- 中：按需本地运行环境 -->
    <rect x="372" y="220" width="296" height="114" rx="16" fill="#15263D" stroke="#3D87D4" stroke-width="1.5"/>
    <text x="392" y="248" fill="#EDF5FF" font-size="15.5" font-weight="700">本地运行环境 (proot · :8787)</text>
    <text x="392" y="270" fill="#A5C3E6" font-size="11.5">Ubuntu 24.04 · Node 24 · Python 3.12</text>
    <text x="392" y="290" fill="#86A7CE" font-size="11">单文件桥 :8788 · python-docx / openpyxl / pptx</text>
    <rect x="392" y="302" width="74" height="22" rx="11" fill="#D99026" fill-opacity=".28"/>
    <text x="429" y="317" text-anchor="middle" fill="#F8D28B" font-size="10.5">自动按需</text>
    <text x="476" y="317" fill="#7FA2C9" font-size="10.5">空闲自动回收 · Zstd 压缩</text>

    <!-- 右：远程 MCP 与电脑宿主 -->
    <rect x="692" y="220" width="296" height="114" rx="16" fill="#15263D" stroke="#345075" stroke-width="1.5"/>
    <text x="712" y="248" fill="#EDF5FF" font-size="15.5" font-weight="700">远程 MCP &amp; 局域网电脑宿主</text>
    <text x="712" y="270" fill="#A5C3E6" font-size="11.5">腾讯文档 / Context7 / Notion / 自定义 MCP</text>
    <text x="712" y="290" fill="#86A7CE" font-size="11">同 Wi-Fi 自动发现电脑 dsh · 断线重连</text>
    <rect x="712" y="302" width="74" height="22" rx="11" fill="#1F9D63" fill-opacity=".28"/>
    <text x="749" y="317" text-anchor="middle" fill="#9BF0C3" font-size="10.5">按需扩展</text>
    <text x="796" y="317" fill="#7FA2C9" font-size="10.5">写入审批保护</text>

    <!-- 底层支撑 -->
    <rect x="52" y="362" width="450" height="58" rx="14" fill="#111E31" stroke="#2D4363"/>
    <text x="72" y="387" fill="#DCE8FA" font-size="14" font-weight="650">HostService 原生前台服务 &amp; 语音引擎</text>
    <text x="72" y="407" fill="#829EC4" font-size="11.5">生命周期看门狗 · 桌面搜索小组件 · 悬浮球 · 离线 ASR / TTS</text>

    <rect x="538" y="362" width="450" height="58" rx="14" fill="#111E31" stroke="#2D4363"/>
    <text x="558" y="387" fill="#DCE8FA" font-size="14" font-weight="650">共享持久化工作区 &amp; Vault 备份</text>
    <text x="558" y="407" fill="#829EC4" font-size="11.5">&lt;filesDir&gt;/workspace ↔ /root/work · MEMORY.md · .zip 全量导出还原</text>

    <path d="M200 334V358" fill="none" stroke="#466287" stroke-width="1.5" stroke-dasharray="4 4" marker-end="url(#arrowSoft)"/>
    <path d="M520 334V358" fill="none" stroke="#466287" stroke-width="1.5" stroke-dasharray="4 4" marker-end="url(#arrowSoft)"/>
    <path d="M840 334V358" fill="none" stroke="#466287" stroke-width="1.5" stroke-dasharray="4 4" marker-end="url(#arrowSoft)"/>

    <rect x="52" y="442" width="936" height="34" rx="17" fill="#15263D" stroke="#2D4363"/>
    <text x="520" y="463" text-anchor="middle" fill="#9EC1EA" font-size="12">DeepSeek 账号 OAuth + 43 渠道统一密钥 · 所有会话、记忆与工作区文件均在设备本地可控</text>
  </g>
</svg>`;
}

function socialSvg(iconUri, xiaojiUri) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="640" viewBox="0 0 1280 640" role="img" aria-labelledby="t d">
  <title id="t">Crabstack · dsh-palm — 把 AI 工作台装进口袋</title>
  <desc id="d">运行在 Android 上的 DeepSeek Harness 本机宿主：个人长期记忆自动收集、MCP 连接器、本地运行环境与小寄寄桌宠。</desc>
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0D1A2D"/><stop offset="1" stop-color="#07101C"/></linearGradient>
    <linearGradient id="wave" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1A4B7A" stop-opacity="0"/><stop offset="1" stop-color="#1E6DA8" stop-opacity=".55"/></linearGradient>
    <pattern id="grid" width="46" height="46" patternUnits="userSpaceOnUse"><path d="M46 0H0V46" fill="none" stroke="#6FA6E2" stroke-opacity=".07"/></pattern>
    <radialGradient id="glow" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#38A3E8" stop-opacity=".42"/><stop offset="1" stop-color="#38A3E8" stop-opacity="0"/></radialGradient>
  </defs>
  <rect width="1280" height="640" fill="url(#bg)"/>
  <rect width="1280" height="640" fill="url(#grid)"/>
  <path d="M0 490 Q 320 430, 640 490 T 1280 465 L 1280 640 L 0 640 Z" fill="url(#wave)"/>
  <circle cx="1080" cy="80" r="320" fill="url(#glow)"/>

  ${roundedIconMarkup('socIc', 84, 96, 120, iconUri, true)}
  <text x="228" y="162" fill="#F2F7FF" font-family="${FONT}" font-size="68" font-weight="750">Crabstack</text>
  <text x="232" y="198" fill="#7D9BC0" font-family="${MONO}" font-size="16" letter-spacing="6">DSH PALM · ANDROID</text>

  <text x="84" y="302" fill="#F2F7FF" font-family="${FONT}" font-size="42" font-weight="700">把 AI 工作台装进口袋</text>
  <text x="86" y="360" fill="#A6C0DF" font-family="${FONT}" font-size="21">基于 DeepSeek Harness · 个人长期记忆 · MCP 连接器 · 本地运行环境</text>

  <g transform="translate(84 424)">
    <rect width="144" height="36" rx="18" fill="#13253D" stroke="#2D4D73"/>
    <text x="72" y="23" text-anchor="middle" fill="#9FD3FF" font-family="${MONO}" font-size="13">Android arm64</text>
    <rect x="158" width="154" height="36" rx="18" fill="#13253D" stroke="#2D4D73"/>
    <text x="235" y="23" text-anchor="middle" fill="#9FD3FF" font-family="${MONO}" font-size="13">V4.1-Flash-1214</text>
    <rect x="326" width="148" height="36" rx="18" fill="#13253D" stroke="#2D4D73"/>
    <text x="400" y="23" text-anchor="middle" fill="#9FD3FF" font-family="${FONT}" font-size="13">MCP + 自动记忆</text>
    <rect x="488" width="106" height="36" rx="18" fill="#13253D" stroke="#2D4D73"/>
    <text x="541" y="23" text-anchor="middle" fill="#9FD3FF" font-family="${MONO}" font-size="13">AGPL-3.0</text>
  </g>

  <image href="${xiaojiUri}" x="854" y="160" width="330" height="330" preserveAspectRatio="xMidYMid meet"/>
</svg>`;
}

async function writeSvg(name, content) {
  await mkdir(site, { recursive: true });
  await writeFile(path.join(site, name), content, 'utf8');
}

async function main() {
  await mkdir(site, { recursive: true });
  await mkdir(path.join(petsOut, 'preview'), { recursive: true });

  // 1. 从 Crabstack 官方 app/assets/icon.png 生成全套站点图标
  const appIconPath = path.join(root, 'app/assets/icon.png');
  for (const [filename, size] of [
    ['icon-512.png', 512],
    ['icon-192.png', 192],
    ['apple-touch-icon.png', 180],
    ['favicon-32.png', 32],
  ]) {
    const rx = Math.round(size * 0.22);
    const mask = Buffer.from(
      `<svg width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${rx}" ry="${rx}" fill="#fff"/></svg>`,
    );
    const buf = await sharp(appIconPath)
      .resize(size, size, { fit: 'cover' })
      .composite([{ input: mask, blend: 'dest-in' }])
      .png({ compressionLevel: 9 })
      .toBuffer();
    await writeFile(path.join(site, filename), buf);
  }
  const iconUri256 = await loadDataUriPng(appIconPath, 256);
  await writeSvg('icon.svg', faviconSvg(iconUri256));

  // 2. 桌宠资产：小寄寄（xiaoji）+ Deepy + 鲸娘
  await mkdir(path.join(petsOut, 'xiaoji'), { recursive: true });
  for (const state of XIAOJI_STATES) {
    const src = path.join(root, `app/assets/pets/xiaoji/${state}.png`);
    const outPng = await sharp(src)
      .resize(320, 320, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png({ compressionLevel: 9 })
      .toBuffer();
    await writeFile(path.join(petsOut, 'xiaoji', `${state}.png`), outPng);
    if (['idle', 'thinking', 'working', 'juggling', 'sleeping', 'success'].includes(state)) {
      const preview = await sharp(src)
        .resize(256, 256, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .png({ compressionLevel: 9 })
        .toBuffer();
      await writeFile(path.join(petsOut, 'preview', `xiaoji-${state}.png`), preview);
    }
  }

  for (const pet of ['deepy', 'maid']) {
    await mkdir(path.join(petsOut, pet), { recursive: true });
    for (const state of SPRITE_STATES) {
      await copyFile(
        path.join(root, `app/assets/pets/${pet}/sheets/${state}.png`),
        path.join(petsOut, pet, `${state}.png`),
      );
    }
    for (const state of ['idle', 'thinking', 'working', 'attention', 'juggling', 'sleeping']) {
      const source = path.join(root, `app/assets/pets/${pet}/sheets/${state}.png`);
      const frame = await sharp(source)
        .extract({ left: 256, top: 0, width: 128, height: 128 })
        .resize(256, 256, { kernel: 'nearest' })
        .png({ compressionLevel: 9 })
        .toBuffer();
      await writeFile(path.join(petsOut, 'preview', `${pet}-${state}.png`), frame);
    }
  }

  // 3. README Hero（明暗 × 中英）与展示图（明暗）
  const xiaojiWorkingUri = await loadDataUriPng(path.join(root, 'app/assets/pets/xiaoji/working.png'), 256);

  const heroZhLight = heroSvg('zh', false, iconUri256, xiaojiWorkingUri);
  const heroZhDark = heroSvg('zh', true, iconUri256, xiaojiWorkingUri);
  const heroEnLight = heroSvg('en', false, iconUri256, xiaojiWorkingUri);
  const heroEnDark = heroSvg('en', true, iconUri256, xiaojiWorkingUri);

  await writeSvg('hero-zh-light.svg', heroZhLight);
  await writeSvg('hero-zh-dark.svg', heroZhDark);
  await writeSvg('hero-en-light.svg', heroEnLight);
  await writeSvg('hero-en-dark.svg', heroEnDark);
  await writeSvg('hero-zh.svg', heroZhLight);
  await writeSvg('hero-en.svg', heroEnLight);

  const chatLight = showcaseChat(false, xiaojiWorkingUri);
  const chatDark = showcaseChat(true, xiaojiWorkingUri);
  const memLight = showcaseMemory(false);
  const memDark = showcaseMemory(true);
  const officeLight = showcaseOffice(false);
  const officeDark = showcaseOffice(true);
  const hostsLight = showcaseHosts(false, iconUri256, xiaojiWorkingUri);
  const hostsDark = showcaseHosts(true, iconUri256, xiaojiWorkingUri);
  const flow = flowSvg();

  await writeSvg('showcase-chat-light.svg', chatLight);
  await writeSvg('showcase-chat-dark.svg', chatDark);
  // 兼容旧引用路径
  await writeSvg('showcase-engines-light.svg', memLight);
  await writeSvg('showcase-engines-dark.svg', memDark);
  await writeSvg('showcase-memory-light.svg', memLight);
  await writeSvg('showcase-memory-dark.svg', memDark);
  await writeSvg('showcase-office-light.svg', officeLight);
  await writeSvg('showcase-office-dark.svg', officeDark);
  await writeSvg('showcase-hosts-light.svg', hostsLight);
  await writeSvg('showcase-hosts-dark.svg', hostsDark);
  await writeSvg('flow.svg', flow);

  // 同步输出全新文件名的 2x 高清 PNG（供 GitHub README 直出：彻底绕开 Camo 旧图缓存并保证跨平台中文字体与内嵌图标一致）
  const renderPng = async (name, svgText, width, height) => {
    const buf = await sharp(Buffer.from(svgText), { density: 180 })
      .resize(width, height)
      .png({ compressionLevel: 9 })
      .toBuffer();
    await writeFile(path.join(site, name), buf);
  };

  await Promise.all([
    renderPng('crabstack-hero-zh-light.png', heroZhLight, 1600, 491),
    renderPng('crabstack-hero-zh-dark.png', heroZhDark, 1600, 491),
    renderPng('crabstack-hero-en-light.png', heroEnLight, 1600, 491),
    renderPng('crabstack-hero-en-dark.png', heroEnDark, 1600, 491),
    renderPng('crabstack-showcase-chat-light.png', chatLight, 1600, 600),
    renderPng('crabstack-showcase-chat-dark.png', chatDark, 1600, 600),
    renderPng('crabstack-showcase-memory-light.png', memLight, 1600, 560),
    renderPng('crabstack-showcase-memory-dark.png', memDark, 1600, 560),
    renderPng('crabstack-showcase-office-light.png', officeLight, 1600, 560),
    renderPng('crabstack-showcase-office-dark.png', officeDark, 1600, 560),
    renderPng('crabstack-showcase-hosts-light.png', hostsLight, 1600, 533),
    renderPng('crabstack-showcase-hosts-dark.png', hostsDark, 1600, 533),
    renderPng('crabstack-flow.png', flow, 1560, 750),
  ]);

  // 同步刷新 demo-poster.png（取代旧 0.2.2 截图）
  await writeFile(
    path.join(site, 'demo-poster.png'),
    await sharp(Buffer.from(chatLight), { density: 160 }).resize(1200, 450).png({ compressionLevel: 9 }).toBuffer(),
  );

  // GitHub Social preview（1280×640）
  const social = socialSvg(iconUri256, xiaojiWorkingUri);
  await writeSvg('social-preview.svg', social);
  await writeFile(
    path.join(site, 'social-preview.png'),
    await sharp(Buffer.from(social), { density: 180 }).resize(1280, 640).png({ compressionLevel: 9 }).toBuffer(),
  );

  console.log('site assets (Crabstack v0.2.36): done');
}

await main();
