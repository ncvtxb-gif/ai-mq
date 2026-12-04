import { api, FeishuContact } from '../services/api';

interface FeishuH5Sdk {
  config: (opts: {
    appId: string;
    timestamp: number;
    nonceStr: string;
    signature: string;
    jsApiList: string[];
    onSuccess?: (res: unknown) => void;
    onFail?: (err: unknown) => void;
  }) => void;
  ready: (cb: () => void) => void;
  error?: (cb: (err: unknown) => void) => void;
}

interface FeishuTT {
  chooseContact?: (opts: Record<string, unknown>) => void;
  chooseChat?: (opts: Record<string, unknown>) => void;
  docsPicker?: (opts: Record<string, unknown>) => void;
}

declare global {
  interface Window {
    h5sdk?: FeishuH5Sdk;
    tt?: FeishuTT;
  }
}

let configuredUrl = '';
let configPromise: Promise<void> | null = null;

export function isInFeishuClient(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /Lark|Feishu/i.test(ua) || Boolean(window.h5sdk && window.tt);
}

function formatSdkError(err: unknown): string {
  if (!err) return '未知错误';
  if (typeof err === 'string') return err;
  const obj = err as Record<string, unknown>;
  const msg = String(obj.errString || obj.errMsg || obj.message || '');
  const code = obj.errno !== undefined ? ` (${obj.errno})` : '';
  return (msg || JSON.stringify(err)) + code;
}

function isCancelError(err: unknown): boolean {
  const s = formatSdkError(err).toLowerCase();
  return s.includes('cancel') || s.includes('取消') || s.includes('(100)');
}

/**
 * 在飞书客户端内完成 JS-SDK 鉴权（按当前页面 URL 自动缓存，无需重复签名）。
 * 依赖飞书开发者后台配置网页安全域名：meetingquality.sweetnight.com.cn
 */
export async function ensureFeishuJsSdkReady(): Promise<void> {
  if (!isInFeishuClient()) {
    throw new Error('当前非飞书客户端环境，请在飞书桌面端或手机端内打开「会议精灵」使用原生选人/选群');
  }
  if (!window.h5sdk || !window.tt) {
    throw new Error('飞书 JS-SDK 尚未加载完成，请稍后重试或刷新页面');
  }

  const currentUrl = window.location.href.split('#')[0];
  if (configuredUrl === currentUrl && configPromise) {
    return configPromise;
  }

  configuredUrl = currentUrl;
  configPromise = (async () => {
    const cfg = await api.getFeishuJsapiConfig(currentUrl);
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(
            new Error(
              '飞书 JSAPI 鉴权超时：请确认飞书开放平台后台「安全设置 → H5 可信域名」已添加当前域名'
            )
          );
        }
      }, 8000);

      const finishOk = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve();
      };
      const finishErr = (err: unknown) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        const detail = formatSdkError(err);
        if (/domain|url|333441|signature|auth|permission/i.test(detail)) {
          reject(
            new Error(
              `飞书 JSAPI 鉴权失败（${detail}）。请确认飞书后台「网页应用 → 安全域名」已配置 ${window.location.host}`
            )
          );
        } else {
          reject(new Error(`飞书 JSAPI 鉴权失败：${detail}`));
        }
      };

      try {
        window.h5sdk!.config({
          appId: cfg.appId,
          timestamp: cfg.timestamp,
          nonceStr: cfg.nonceStr,
          signature: cfg.signature,
          jsApiList: ['chooseContact', 'chooseChat', 'docsPicker'],
          onSuccess: () => {
            try {
              window.h5sdk!.ready(() => finishOk());
            } catch {
              finishOk();
            }
          },
          onFail: (err) => finishErr(err),
        });
      } catch (e) {
        finishErr(e);
      }
    });
  })().catch((err) => {
    // 鉴权失败时清空缓存，允许用户配置安全域名或重试时重新签名
    configuredUrl = '';
    configPromise = null;
    throw err;
  });

  return configPromise;
}

export interface ChooseContactResult {
  cancelled: boolean;
  users: FeishuContact[];
  departmentIds: string[];
}

export async function invokeFeishuChooseContact(
  selectedUserIds: string[] = []
): Promise<ChooseContactResult> {
  await ensureFeishuJsSdkReady();
  if (!window.tt?.chooseContact) {
    throw new Error('当前飞书客户端版本暂不支持 tt.chooseContact');
  }

  return new Promise<ChooseContactResult>((resolve, reject) => {
    window.tt!.chooseContact!({
      multi: true,
      maxNum: 50,
      enableChooseDepartment: true,
      chosenIds: selectedUserIds.filter((id) => id.startsWith('ou_')),
      success: (res: unknown) => {
        const obj = (res || {}) as Record<string, unknown>;
        const rawData = obj.data;
        const users: FeishuContact[] = [];
        const departmentIds: string[] = [];

        const pushUser = (item: Record<string, unknown>) => {
          const id = String(item.openId || item.open_id || item.id || '').trim();
          const name = String(item.name || '').trim();
          const avatars = item.avatarUrls as string[] | undefined;
          const avatar = String(
            (Array.isArray(avatars) && avatars[0]) || item.avatar || item.avatarUrl || ''
          ).trim();
          const deptId = String(item.openDepartmentId || item.departmentId || '').trim();

          if (id.startsWith('ou_') && name) {
            users.push({
              id,
              name,
              kind: 'user',
              avatar: avatar || undefined,
            });
          } else if (id.startsWith('od-')) {
            departmentIds.push(id);
          } else if (deptId && !id) {
            departmentIds.push(deptId);
          }
        };

        if (Array.isArray(rawData)) {
          rawData.forEach((entry) => {
            if (entry && typeof entry === 'object') {
              pushUser(entry as Record<string, unknown>);
            }
          });
        } else if (rawData && typeof rawData === 'object') {
          const dataObj = rawData as Record<string, unknown>;
          if (Array.isArray(dataObj.users)) {
            dataObj.users.forEach((u) => {
              if (u && typeof u === 'object') pushUser(u as Record<string, unknown>);
            });
          }
          if (Array.isArray(dataObj.departments)) {
            dataObj.departments.forEach((d) => {
              if (d && typeof d === 'object') {
                const dm = d as Record<string, unknown>;
                const did = String(dm.openDepartmentId || dm.departmentId || dm.id || '').trim();
                if (did) departmentIds.push(did);
              }
            });
          }
        }

        resolve({
          cancelled: false,
          users,
          departmentIds: Array.from(new Set(departmentIds)),
        });
      },
      fail: (err: unknown) => {
        if (isCancelError(err)) {
          resolve({ cancelled: true, users: [], departmentIds: [] });
          return;
        }
        reject(new Error(`唤起飞书选人失败：${formatSdkError(err)}`));
      },
    });
  });
}

export interface ChooseChatRawItem {
  chatId: string;
  openId?: string;
  name: string;
  avatar?: string;
  chatTypeHint: '' | 'p2p' | 'group';
  hasUserType: boolean;
}

export interface ChooseChatResult {
  cancelled: boolean;
  items: ChooseChatRawItem[];
}

export async function invokeFeishuChooseChat(): Promise<ChooseChatResult> {
  await ensureFeishuJsSdkReady();
  if (!window.tt?.chooseChat) {
    throw new Error('当前飞书客户端版本暂不支持 tt.chooseChat');
  }

  return new Promise<ChooseChatResult>((resolve, reject) => {
    window.tt!.chooseChat!({
      selectType: 0, // 0 = 同时支持选个人（单聊）与群聊
      allowCreateGroup: false,
      multiSelect: true,
      ignoreBot: true,
      ignoreSelf: true,
      externalChat: true, // 同时支持外部联系人与外部群聊
      confirmTitle: '添加为会议参与者',
      success: (res: unknown) => {
        const obj = (res || {}) as Record<string, unknown>;
        const rawList = Array.isArray(obj.data) ? obj.data : [];
        const items: ChooseChatRawItem[] = [];

        rawList.forEach((entry) => {
          if (!entry || typeof entry !== 'object') return;
          const m = entry as Record<string, unknown>;
          const rawId = String(m.id || m.openChatId || m.chatId || '').trim();
          const rawOpenId = String(m.openId || m.open_id || '').trim();
          const openId = rawOpenId.startsWith('ou_')
            ? rawOpenId
            : rawId.startsWith('ou_')
            ? rawId
            : undefined;
          const chatId = rawId.startsWith('oc_') ? rawId : '';
          if (!openId && !chatId) return;

          const name = String(m.name || '').trim() || '飞书参与者';
          const avatars = m.avatarUrls as string[] | undefined;
          const avatar = String(
            (Array.isArray(avatars) && avatars[0]) || m.avatar || ''
          ).trim();

          const rawType = m.chatType ?? m.chat_type;
          const rawTypeStr = rawType === undefined || rawType === null ? '' : String(rawType).toLowerCase().trim();
          let chatTypeHint: '' | 'p2p' | 'group' = '';
          if (rawTypeStr === '0' || rawTypeStr === 'p2p' || rawTypeStr === 'single') {
            chatTypeHint = 'p2p';
          } else if (rawTypeStr === '1' || rawTypeStr === 'group') {
            chatTypeHint = 'group';
          }
          const hasUserType =
            m.userType !== undefined || m.user_type !== undefined;

          items.push({
            chatId,
            openId,
            name,
            avatar: avatar || undefined,
            chatTypeHint,
            hasUserType,
          });
        });

        resolve({ cancelled: false, items });
      },
      fail: (err: unknown) => {
        if (isCancelError(err)) {
          resolve({ cancelled: true, items: [] });
          return;
        }
        reject(new Error(`唤起飞书选择器失败：${formatSdkError(err)}`));
      },
    });
  });
}

export interface FeishuPickedDoc {
  url: string;
  name: string;
}

export interface DocsPickerResult {
  cancelled: boolean;
  docs: FeishuPickedDoc[];
}

/**
 * 唤起飞书原生云文档选择器（tt.docsPicker），直接选择当前用户自己的云文档
 */
export async function invokeFeishuDocsPicker(): Promise<DocsPickerResult> {
  await ensureFeishuJsSdkReady();
  if (!window.tt?.docsPicker) {
    throw new Error('当前飞书客户端版本暂不支持原生云文档选择（tt.docsPicker）');
  }

  return new Promise<DocsPickerResult>((resolve, reject) => {
    window.tt!.docsPicker!({
      pickerTitle: '选择关联的文档',
      pickerConfirm: '确定',
      success: (res: unknown) => {
        const obj = (res || {}) as Record<string, unknown>;
        const rawList = Array.isArray(obj.fileList)
          ? obj.fileList
          : Array.isArray(obj.data)
          ? obj.data
          : [];
        const docs: FeishuPickedDoc[] = [];

        rawList.forEach((entry) => {
          if (!entry || typeof entry !== 'object') return;
          const m = entry as Record<string, unknown>;
          const url = String(m.filePath || m.url || m.link || '').trim();
          const name = String(m.fileName || m.name || m.title || '').trim() || url;
          if (url) {
            docs.push({ url, name });
          }
        });

        resolve({ cancelled: false, docs });
      },
      fail: (err: unknown) => {
        if (isCancelError(err)) {
          resolve({ cancelled: true, docs: [] });
          return;
        }
        reject(new Error(`唤起飞书云文档选择器失败：${formatSdkError(err)}`));
      },
    });
  });
}
