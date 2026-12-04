import { log } from '../log.js';
import { getUi, setUi } from '../db/repos/uiState.js';
import { decodeCb } from './callbacks.js';
import { answerCb, showScreen, type BotContext } from './ui.js';
import { renderHome } from './screens/home.js';
import type { Db } from '../db/db.js';

export type RouteHandler = (c: BotContext, args: string[]) => Promise<void>;
export type TextHandler = (c: BotContext, text: string) => Promise<void>;

export interface Router {
  register(route: string, h: RouteHandler): void;
  dispatch(c: BotContext, data: string): Promise<void>;
  registerTextHandler(awaiting: string, h: TextHandler): void;
  /** Runs for free text when no awaited input is pending. */
  fallbackText: TextHandler;
  handleText(c: BotContext, text: string): Promise<void>;
  /** Replies "No longer available" and shows Home. */
  stale(c: BotContext): Promise<void>;
}

/** Routes that open a text prompt keep `awaiting`; every other tap abandons a pending prompt. */
function opensPrompt(route: string, args: string[]): boolean {
  return (route === 'fs' && (args[0] === 'tx' || args[0] === 'pp')) || (route === 'sts' && args[0] === 'q')
    || (route === 'j' && args.length === 0)
    || (route === 'ja' && (args[0] === 'ra' || args[0] === 're' || args[0] === 'rn' || args[0] === 'dn'));
}

export function createRouter(db: Db): Router {
  const routes = new Map<string, RouteHandler>();
  const texts = new Map<string, TextHandler>();

  const stale = async (c: BotContext) => {
    if (c.callbackQuery) await answerCb(c, 'No longer available');
    else await c.reply('No longer available');
    const uid = c.from?.id;
    if (uid != null) setUi(db, uid, { awaiting: null });
    await showScreen(c, renderHome());
  };

  const router: Router = {
    register: (route, h) => { routes.set(route, h); },
    registerTextHandler: (awaiting, h) => { texts.set(awaiting, h); },
    fallbackText: async (c) => { await showScreen(c, renderHome()); },
    stale,
    async dispatch(c, data) {
      const { route, args } = decodeCb(data);
      const h = routes.get(route);
      try {
        const uid = c.from?.id;
        if (uid != null && !opensPrompt(route, args) && getUi(db, uid).awaiting) setUi(db, uid, { awaiting: null });
        if (!h) return await stale(c);
        await h(c, args);
      } catch (e) {
        log.error({ err: e, route }, 'route handler failed');
        await stale(c).catch(() => {});
      } finally {
        await answerCb(c); // central answer (R15); a no-op when the handler already answered
      }
    },
    async handleText(c, text) {
      const uid = c.from?.id;
      const awaiting = uid == null ? null : getUi(db, uid).awaiting;
      const h = awaiting ? texts.get(awaiting) : undefined;
      try {
        if (h && uid != null) {
          setUi(db, uid, { awaiting: null });
          await h(c, text);
        } else {
          await router.fallbackText(c, text);
        }
      } catch (e) {
        log.error({ err: e }, 'text handler failed');
        await showScreen(c, renderHome());
      }
    },
  };
  return router;
}
