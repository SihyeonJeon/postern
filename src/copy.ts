import { en } from './en.ts';
import { ko } from './ko.ts';

export const copy = { en, ko };
export const duelName = () => process.env.DUEL_NAME || en.page.defaultName;
