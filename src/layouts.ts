/** Shapes of video RepoReel can make. The phone recording is always the same; only the frame around it changes. */
export type Format = 'portrait' | 'square' | 'landscape';
export const FORMATS: Format[] = ['portrait', 'square', 'landscape'];
export type Resolution = 1080 | 720;
export const RESOLUTIONS: Resolution[] = [1080, 720];

export interface Layout {
  format: Format;
  W: number;
  H: number;
  /** Where the phone screen sits. All numbers even. */
  screen: { x: number; y: number; w: number; h: number; radius: number };
  /** Extra CSS for this shape: caption, dots, title card, logo. */
  css: string;
  label: string;
}

const PHONE = 390 / 844;
const even = (n: number) => Math.round(n / 2) * 2;

function phone(h: number, x: number | 'center', y: number, W: number, radius: number) {
  const w = even(h * PHONE);
  return { x: x === 'center' ? even((W - w) / 2) : x, y, w, h, radius };
}

export const LAYOUTS: Record<Format, Layout> = {
  portrait: {
    format: 'portrait', W: 1080, H: 1920, label: '9:16 vertical (Reels, Shorts, TikTok)',
    screen: { x: 220, y: 430, w: 640, h: 1384, radius: 72 },
    css: `.cap{left:70px;right:70px;top:228px;height:170px;font-size:64px;text-align:center;justify-content:center}
      .dots{top:1858px;left:0;right:0;justify-content:center}
      .hooktitle{left:60px;right:60px;top:96px;height:300px;text-align:center}.hooktitle .big{font-size:88px}.hooktitle .sub{margin-top:14px;font-size:36px}
      .logo{position:absolute;top:36px;left:0;right:0;margin:auto;height:60px}.endlogo{height:150px;margin-bottom:50px}
      .tag{bottom:430px}`,
  },
  square: {
    format: 'square', W: 1080, H: 1080, label: '1:1 square (feeds)',
    screen: phone(800, 'center', 216, 1080, 56),
    css: `.cap{left:50px;right:50px;top:28px;height:150px;font-size:54px;text-align:center;justify-content:center}
      .dots{top:1038px;left:0;right:0;justify-content:center}.dots i{width:12px;height:12px}.dots i.on{width:44px}
      .hooktitle{left:50px;right:50px;top:18px;height:170px;text-align:center}.hooktitle .big{font-size:60px}.hooktitle .sub{margin-top:8px;font-size:26px}
      .logo{position:absolute;top:10px;left:24px;height:44px}.endlogo{height:100px;margin-bottom:30px}
      .center{padding:0 70px}.big{font-size:92px}.sub{font-size:36px;margin-top:24px}.link{font-size:32px;margin-top:36px;padding:20px 32px}
      .tag{bottom:50px;font-size:26px}`,
  },
  landscape: {
    format: 'landscape', W: 1920, H: 1080, label: '16:9 wide (YouTube, web)',
    screen: phone(960, 230, 60, 1920, 64),
    css: `.cap{left:820px;right:110px;top:300px;height:300px;font-size:92px;text-align:left;justify-content:flex-start;line-height:1.04}
      .dots{top:700px;left:820px;right:auto;justify-content:flex-start}
      .hooktitle{left:820px;right:110px;top:230px;height:560px;text-align:left;justify-content:center}.hooktitle .big{font-size:104px}.hooktitle .sub{margin-top:24px;font-size:42px}
      .logo{position:absolute;top:60px;left:820px;height:70px}.endlogo{height:130px;margin-bottom:40px}
      .center{padding:0 240px}.big{font-size:128px}.sub{font-size:48px}
      .tag{bottom:70px}`,
  },
};

export const outputSize = (layout: Layout, resolution: Resolution): { w: number; h: number; scale: number } => {
  const scale = resolution === 720 ? 2 / 3 : 1;
  return { w: even(layout.W * scale), h: even(layout.H * scale), scale };
};
