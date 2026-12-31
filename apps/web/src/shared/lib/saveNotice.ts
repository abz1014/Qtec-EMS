import { createStore } from 'zustand';

/** A Save that failed after its editor was left. Shown (app/SaveNotice) to the user who saved, until closed. */
export interface SaveNoticeState {
  notice: { userId: string; text: string } | null;
}

export const saveNoticeStore = createStore<SaveNoticeState>()(() => ({ notice: null }));

/** A newer message replaces the older one. */
export const reportSaveFailure = (userId: string, text: string) =>
  saveNoticeStore.setState({ notice: { userId, text } });

export const closeSaveNotice = () => saveNoticeStore.setState({ notice: null });
