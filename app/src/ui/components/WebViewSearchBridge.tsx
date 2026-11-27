import React from 'react';
import { AppState, Platform, StyleSheet, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';

import { backgroundSafeSleep, isAppBackgrounded } from '../../lib/backgroundRecovery';
import {
  setWebViewSearchHandler,
  type WebSearchBridgeResult,
  type WebSearchItem,
} from '../../engine/light/webSearchBridge';

interface SearchTarget {
  source: string;
  url: string;
  engine: 'baidu' | 'so';
}

interface ActiveJob {
  id: number;
  targets: SearchTarget[];
  targetIndex: number;
  limit: number;
  signal: AbortSignal;
  errors: string[];
  resolve: (result: WebSearchBridgeResult) => void;
}

const MOBILE_BROWSER_UA =
  'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const WEBVIEW_PER_ENGINE_TIMEOUT_MS = 8_000;

function buildExtractScript(jobId: number, targetIndex: number, engine: 'baidu' | 'so', limit: number): string {
  return `
    (function() {
      var sent = false;
      function send(payload) {
        if (sent) return;
        sent = true;
        try {
          window.ReactNativeWebView.postMessage(JSON.stringify({
            jobId: ${jobId},
            targetIndex: ${targetIndex},
            type: payload.type,
            items: payload.items || [],
            reason: payload.reason || ''
          }));
        } catch (e) {}
      }
      function extract(allowEmpty) {
        try {
          var bodyText = (document.body && document.body.innerText) || '';
          if (/访问异常|安全验证|人机验证|拖动滑块|wappass\\.baidu\\.com/i.test(bodyText)) {
            return send({ type: 'antibot', reason: '页面触发验证拦截' });
          }
          var items = [];
          var seen = Object.create(null);
          function pushItem(title, url, snippet) {
            title = String(title || '').replace(/\\s+/g, ' ').trim();
            url = String(url || '').trim();
            snippet = String(snippet || '').replace(/\\s+/g, ' ').trim().slice(0, 240);
            if (!title || !/^https?:\\/\\//i.test(url)) return;
            if (/^https?:\\/\\/(m\\.)?(baidu|so)\\.com\\/(link|s)\\?/i.test(url)) return;
            if (seen[url]) return;
            seen[url] = true;
            items.push({ title: title, url: url, snippet: snippet });
          }
          if (${JSON.stringify(engine)} === 'baidu') {
            var cards = document.querySelectorAll('.c-result, .result, [data-log]');
            for (var i = 0; i < cards.length && items.length < ${limit}; i++) {
              var card = cards[i];
              var logRaw = card.getAttribute('data-log') || '';
              var url = '';
              if (logRaw) {
                try {
                  var parsedLog = JSON.parse(logRaw);
                  if (parsedLog && typeof parsedLog.mu === 'string') url = parsedLog.mu;
                } catch (e) {}
              }
              var a = card.querySelector('a[href]');
              if (!url && a) {
                var href = a.getAttribute('href') || '';
                if (/^https?:\\/\\//i.test(href) && !/baidu\\.com\\/link/i.test(href)) url = href;
              }
              var h = card.querySelector('h3, h2, .c-title, .t');
              var title = (h && h.innerText) || (a && a.innerText) || '';
              var descEl = card.querySelector('.c-abstract, .c-line-clamp3, .c-line-clamp2, p');
              var snippet = (descEl && descEl.innerText) || '';
              if (!snippet && card.innerText && title) {
                snippet = card.innerText.replace(title, ' ');
              }
              pushItem(title, url, snippet);
            }
          } else {
            var blocks = document.querySelectorAll('li.res-list, .g-card, .res-list');
            for (var j = 0; j < blocks.length && items.length < ${limit}; j++) {
              var block = blocks[j];
              var link = block.querySelector('h3 a[href], a[data-mdurl], a[href]');
              if (!link) continue;
              var md = link.getAttribute('data-mdurl') || '';
              var href = link.getAttribute('href') || '';
              var finalUrl = '';
              if (md && /^https?:\\/\\//i.test(md)) {
                finalUrl = md;
              } else if (href) {
                try {
                  var uObj = new URL(href, location.href);
                  var jumpU = uObj.searchParams.get('u');
                  finalUrl = jumpU && /^https?:\\/\\//i.test(jumpU) ? jumpU : uObj.toString();
                } catch (e) {
                  finalUrl = href;
                }
              }
              var tEl = block.querySelector('h3, .res-title') || link;
              var dEl = block.querySelector('.res-desc, .desc, p');
              pushItem(tEl ? tEl.innerText : '', finalUrl, dEl ? dEl.innerText : '');
            }
          }
          if (items.length > 0 || allowEmpty) {
            send({ type: 'results', items: items });
            return true;
          }
          return false;
        } catch (err) {
          send({ type: 'error', reason: String(err && err.message ? err.message : err) });
          return true;
        }
      }
      if (!extract(false)) {
        setTimeout(function() { extract(true); }, 450);
      }
    })();
    true;
  `;
}

/**
 * 隐藏 WebView 搜索桥接：在 AppShell 挂载后接管轻引擎无法靠裸 fetch 通过的反爬搜索页。
 */
export function WebViewSearchBridge(): React.ReactElement | null {
  const [active, setActive] = React.useState<{
    jobId: number;
    targetIndex: number;
    target: SearchTarget;
  } | null>(null);
  const webViewRef = React.useRef<React.ComponentRef<typeof WebView>>(null);
  const jobRef = React.useRef<ActiveJob | null>(null);
  const queueRef = React.useRef<Promise<void>>(Promise.resolve());
  const nextIdRef = React.useRef(1);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = React.useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const finishJob = React.useCallback(
    (result: WebSearchBridgeResult) => {
      clearTimer();
      const job = jobRef.current;
      jobRef.current = null;
      setActive(null);
      job?.resolve(result);
    },
    [clearTimer],
  );

  const advanceTarget = React.useCallback(
    (reason: string) => {
      clearTimer();
      const job = jobRef.current;
      if (!job) return;
      if (job.signal.aborted) {
        finishJob({ source: 'WebView', items: [], error: '请求已取消' });
        return;
      }
      const prevTarget = job.targets[job.targetIndex];
      if (prevTarget) job.errors.push(`${prevTarget.source}(WebView): ${reason}`);
      const nextIndex = job.targetIndex + 1;
      const nextTarget = job.targets[nextIndex];
      if (!nextTarget) {
        finishJob({
          source: 'WebView',
          items: [],
          error: job.errors.join('；') || 'WebView 未获取到结果',
        });
        return;
      }
      if (isAppBackgrounded()) {
        finishJob({
          source: 'WebView',
          items: [],
          error: '应用处于后台，已跳过 WebView 搜索',
        });
        return;
      }
      job.targetIndex = nextIndex;
      setActive({ jobId: job.id, targetIndex: nextIndex, target: nextTarget });
      timerRef.current = setTimeout(() => {
        advanceTarget('页面加载超时');
      }, WEBVIEW_PER_ENGINE_TIMEOUT_MS);
      const expectedId = job.id;
      void backgroundSafeSleep(WEBVIEW_PER_ENGINE_TIMEOUT_MS, job.signal).then((ok) => {
        if (ok && jobRef.current?.id === expectedId && jobRef.current.targetIndex === nextIndex) {
          advanceTarget('页面加载超时');
        }
      });
    },
    [clearTimer, finishJob],
  );

  React.useEffect(() => {
    if (Platform.OS === 'web') return;
    const appStateSub = AppState.addEventListener('change', (next) => {
      // 退到后台时系统暂停 WebView 渲染且 JS 定时器被冻结，立即释放搜索槽位避免阻塞轻引擎 Agent 循环
      if (next === 'background' && jobRef.current) {
        finishJob({ source: 'WebView', items: [], error: '切入后台跳过 WebView 搜索' });
      }
    });
    setWebViewSearchHandler((query, limit, signal) => {
      const nextRun = queueRef.current.then(
        () =>
          new Promise<WebSearchBridgeResult>((resolve) => {
            if (signal.aborted) {
              resolve({ source: 'WebView', items: [], error: '请求已取消' });
              return;
            }
            if (isAppBackgrounded()) {
              resolve({ source: 'WebView', items: [], error: '应用处于后台，跳过 WebView 搜索' });
              return;
            }
            const encoded = encodeURIComponent(query);
            const id = nextIdRef.current++;
            const targets: SearchTarget[] = [
              { source: '百度搜索', url: `https://m.baidu.com/s?word=${encoded}`, engine: 'baidu' },
              { source: '360搜索', url: `https://m.so.com/s?q=${encoded}`, engine: 'so' },
            ];
            const job: ActiveJob = {
              id,
              targets,
              targetIndex: 0,
              limit,
              signal,
              errors: [],
              resolve: (res) => {
                signal.removeEventListener('abort', onAbort);
                resolve(res);
              },
            };
            const onAbort = () => {
              if (jobRef.current?.id === id) {
                finishJob({ source: 'WebView', items: [], error: '请求已取消' });
              }
            };
            signal.addEventListener('abort', onAbort, { once: true });
            jobRef.current = job;
            setActive({ jobId: id, targetIndex: 0, target: targets[0]! });
            timerRef.current = setTimeout(() => {
              if (jobRef.current?.id === id) advanceTarget('页面加载超时');
            }, WEBVIEW_PER_ENGINE_TIMEOUT_MS);
            void backgroundSafeSleep(WEBVIEW_PER_ENGINE_TIMEOUT_MS, signal).then((ok) => {
              if (ok && jobRef.current?.id === id && jobRef.current.targetIndex === 0) {
                advanceTarget('页面加载超时');
              }
            });
          }),
      );
      queueRef.current = nextRun.then(
        () => undefined,
        () => undefined,
      );
      return nextRun;
    });
    return () => {
      appStateSub.remove();
      setWebViewSearchHandler(null);
      if (jobRef.current) {
        finishJob({ source: 'WebView', items: [], error: '组件已卸载' });
      }
    };
  }, [advanceTarget, finishJob]);

  const onMessage = React.useCallback(
    (event: WebViewMessageEvent) => {
      const job = jobRef.current;
      if (!job) return;
      try {
        const data = JSON.parse(event.nativeEvent.data) as {
          jobId?: number;
          targetIndex?: number;
          type?: string;
          items?: WebSearchItem[];
          reason?: string;
        };
        if (data.jobId !== job.id || data.targetIndex !== job.targetIndex) return;
        const target = job.targets[job.targetIndex];
        if (!target) return;
        if (data.type === 'results' && Array.isArray(data.items) && data.items.length > 0) {
          finishJob({ source: `${target.source}(WebView)`, items: data.items.slice(0, job.limit) });
          return;
        }
        advanceTarget(data.reason || '未解析到结果条目');
      } catch {
        advanceTarget('结果解析失败');
      }
    },
    [advanceTarget, finishJob],
  );

  if (Platform.OS === 'web' || !active) return null;

  return (
    <View style={styles.hiddenContainer} pointerEvents="none">
      <WebView
        ref={webViewRef}
        key={`${active.jobId}-${active.targetIndex}`}
        source={{ uri: active.target.url, headers: { 'Accept-Language': 'zh-CN,zh;q=0.9' } }}
        userAgent={MOBILE_BROWSER_UA}
        javaScriptEnabled
        domStorageEnabled
        onLoadEnd={() => {
          const job = jobRef.current;
          if (!job || job.id !== active.jobId || job.targetIndex !== active.targetIndex) return;
          webViewRef.current?.injectJavaScript(
            buildExtractScript(active.jobId, active.targetIndex, active.target.engine, job.limit),
          );
        }}
        onError={(e: { nativeEvent?: { description?: string } }) => {
          const job = jobRef.current;
          if (!job || job.id !== active.jobId || job.targetIndex !== active.targetIndex) return;
          advanceTarget(e.nativeEvent?.description || '页面加载失败');
        }}
        onMessage={onMessage}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  hiddenContainer: {
    position: 'absolute',
    left: -2000,
    top: 0,
    width: 360,
    height: 520,
    opacity: 0.01,
  },
});
