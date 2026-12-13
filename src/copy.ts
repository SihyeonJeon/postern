import { en } from './en.ts';

export { en as copy };
export const duelName = (fallback: string = en.page.defaultName) => process.env.DUEL_NAME || fallback;
