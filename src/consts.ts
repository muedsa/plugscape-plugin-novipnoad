/** 站点常量。按需求固定站点地址，不再做地址探测或远程配置拉取。 */

export const SITE_URL = "https://www.novipnoad.uk";

/** 播放器站点主机名，也用作播放地址解密时的 host。 */
export const PLAY_HOST = "player.novipnoad.uk";

/**
 * 播放器站点根地址。Kotlin 原实现使用 http，这里改用 https，
 * 既避开 Android 默认禁止明文流量的问题，也避免中间设备改写响应。
 */
export const PLAY_URL = `https://${PLAY_HOST}`;

export const CHROME_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0.0.0 Safari/537.36";

export const SEC_CH_UA =
  '"Chromium";v="130", "Google Chrome";v="130", "Not?A_Brand";v="99"';

/** 单次网络请求上限。宿主默认调用时限 30 秒，用户还可以调高。 */
export const REQUEST_TIMEOUT_MS = 20_000;

/** 站点卡片的原始尺寸，用来换算封面比例。 */
export const CARD_WIDTH = 273;
export const CARD_HEIGHT = 150;
export const CARD_ASPECT = CARD_WIDTH / CARD_HEIGHT;

/** 站点图片有防盗链，卡片、封面和背景图都要带上这几个请求头。 */
export const IMAGE_HEADERS: Readonly<Record<string, string>> = {
  Referer: `${SITE_URL}/`,
  "User-Agent": CHROME_USER_AGENT,
};
