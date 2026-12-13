import { en } from './en.ts';

export { en as copy };
export const duelName = () => process.env.DUEL_NAME || en.page.defaultName;
