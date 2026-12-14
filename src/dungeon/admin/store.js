// Shared admin page state: the saved balance and the draft being edited (kept in localStorage).
import { compact, diff, validate } from '../balance.js';

const DRAFT = 'dungeonAdminDraft';

export const store = {
    saved: { ver: 0, overrides: {}, defaultsHash: '' },
    draft: {},
    listeners: new Set(),

    loadDraft(){
        try {
            const d = JSON.parse(localStorage.getItem(DRAFT) || 'null');
            this.draft = d && d.overrides ? d.overrides : { ...this.saved.overrides };
        }
        catch (e){
            this.draft = { ...this.saved.overrides };
        }
    },

    saveDraft(){
        if (this.changes().length || this.errors().length){
            localStorage.setItem(DRAFT, JSON.stringify({ base: this.saved.ver, overrides: this.draft }));
        }
        else {
            localStorage.removeItem(DRAFT);
        }
    },

    setSaved(b){
        this.saved = { ver: b.ver, overrides: b.overrides || {}, defaultsHash: b.defaultsHash || this.saved.defaultsHash };
    },

    resetDraft(){
        this.draft = { ...this.saved.overrides };
        localStorage.removeItem(DRAFT);
        this.emit();
    },

    set(path, value, def){
        if (value === def){ delete this.draft[path]; }
        else { this.draft[path] = value; }
        this.saveDraft();
        this.emit();
    },

    replaceDraft(overrides){
        this.draft = { ...overrides };
        this.saveDraft();
        this.emit();
    },

    // Only well-formed values count as changes; bad ones show up in errors().
    cleanDraft(){
        return compact(this.draft);
    },

    changes(){
        return diff(this.saved.overrides, this.cleanDraft());
    },

    errors(){
        return validate(this.cleanDraft());
    },

    emit(){
        this.listeners.forEach(fn => fn());
    },

    on(fn){
        this.listeners.add(fn);
    }
};
