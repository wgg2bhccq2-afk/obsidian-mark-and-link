const { Plugin, Notice, normalizePath, PluginSettingTab, Setting } = require('obsidian');

// Regex pre-compilati per massime prestazioni
const REGEX_BRACKETS = /[\[\]]/g;
const REGEX_NEWLINES = /[\r\n]+/g;
const REGEX_MARKDOWN = /[*_~`#^|]/g;
const REGEX_INVALID_OS_CHARS = /[\/\\?%*:|"<>]/g;
const REGEX_TRAILING_DOTS_SPACES = /[. ]+$/g;
const REGEX_MULTIPLE_SPACES = /\s+/g;

// Identifica le parole ignorando la punteggiatura
const REGEX_WORDS = /[^\s.,!?;:()\[\]{}'"]+/g;

// Impostazioni di default
const DEFAULT_SETTINGS = {
    folderOption: 'same_folder', // 'same_folder' oppure 'custom_folder'
    customFolderPath: ''
};

module.exports = class MarkAndLinkPlugin extends Plugin {
    async onload() {
        await this.loadSettings();

        // Aggiunge la scheda impostazioni in Obsidian
        this.addSettingTab(new MarkAndLinkSettingTab(this.app, this));

        // Comando base (Cmd + Shift + E)
        this.addCommand({
            id: 'mark-and-link-selection',
            name: 'Crea Link e Nota (Selezione / Parola singola)',
            editorCallback: (editor, view) => {
                this.processSelectionAndLink(editor, view);
            },
            hotkeys: [{ modifiers: ["Mod", "Shift"], key: "e" }]
        });

        // Registrazione Cmd + Alt + 1..9
        for (let i = 1; i <= 9; i++) {
            this.addCommand({
                id: `mark-and-link-previous-${i}`,
                name: `Crea Link includendo ${i} parole totali`,
                editorCallback: (editor, view) => {
                    this.processNPrecedingWords(editor, view, i);
                },
                hotkeys: [{ modifiers: ["Mod", "Alt"], key: i.toString() }]
            });
        }
    }

    async loadSettings() {
        this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    }

    async saveSettings() {
        await this.saveData(this.settings);
    }

    // Gestione Cmd + Alt + [1-9]
    processNPrecedingWords(editor, view, totalWordsCount) {
        const cursor = editor.getCursor();
        const lineText = editor.getLine(cursor.line);

        const wordRange = editor.wordAt(cursor);
        const endCh = wordRange ? wordRange.to.ch : cursor.ch;

        const textToAnalyze = lineText.slice(0, endCh);
        const matches = [...textToAnalyze.matchAll(REGEX_WORDS)];

        if (matches.length === 0) return;

        const targetIndex = Math.max(0, matches.length - totalWordsCount);
        const startCh = matches[targetIndex].index;

        const rangeToReplace = {
            from: { line: cursor.line, ch: startCh },
            to: { line: cursor.line, ch: endCh }
        };

        const selectedText = editor.getRange(rangeToReplace.from, rangeToReplace.to);
        this.executeLinkCreation(editor, view, selectedText, rangeToReplace);
    }

    // Gestione Cmd + Shift + E
    processSelectionAndLink(editor, view) {
        let selectedText = editor.getSelection();
        let rangeToReplace = null;

        if (!selectedText || selectedText.length === 0) {
            const cursor = editor.getCursor();
            const wordRange = editor.wordAt(cursor);
            if (wordRange) {
                selectedText = editor.getRange(wordRange.from, wordRange.to);
                rangeToReplace = wordRange;
            }
        }

        if (!selectedText || selectedText.trim().length === 0) return;

        const targetFrom = rangeToReplace ? rangeToReplace.from : editor.getCursor('from');
        const targetTo = rangeToReplace ? rangeToReplace.to : editor.getCursor('to');

        this.executeLinkCreation(editor, view, selectedText, { from: targetFrom, to: targetTo });
    }

    // Generazione del Link e Creazione Nota
    executeLinkCreation(editor, view, selectedText, rangeToReplace) {
        if (!selectedText) return;

        const match = selectedText.match(/^([\s.,!?;:()\[\]{}'"]*)(.*?)([\s.,!?;:()\[\]{}'"]*)$/s);
        if (!match || !match[2].trim()) return;

        const leadingPunct = match[1];
        let coreText = match[2].trim();
        let trailingPunct = match[3];

        const innerPunctMatch = coreText.match(/^(.*?)([\s.,!?;:()\[\]{}'"]+)$/s);
        if (innerPunctMatch) {
            coreText = innerPunctMatch[1].trim();
            trailingPunct = innerPunctMatch[2] + trailingPunct;
        }

        const rawText = coreText.replace(REGEX_BRACKETS, '').trim();
        if (rawText.length === 0) return;

        const cleanName = rawText
            .replace(REGEX_NEWLINES, ' ')
            .replace(REGEX_MARKDOWN, '')
            .replace(REGEX_INVALID_OS_CHARS, '')
            .replace(REGEX_MULTIPLE_SPACES, ' ')
            .replace(REGEX_TRAILING_DOTS_SPACES, '')
            .trim();

        if (cleanName.length === 0) return;

        const cleanAlias = coreText
            .replace(REGEX_BRACKETS, '')
            .replace(/\|/g, '')
            .replace(REGEX_NEWLINES, ' ')
            .replace(REGEX_MULTIPLE_SPACES, ' ')
            .trim();

        const linkText = (cleanName === cleanAlias)
            ? `[[${cleanName}]]`
            : `[[${cleanName}|${cleanAlias}]]`;

        const replacementText = `${leadingPunct}${linkText}${trailingPunct}`;

        editor.replaceRange(replacementText, rangeToReplace.from, rangeToReplace.to);
        
        const replacementLines = replacementText.split('\n');
        editor.setCursor({
            line: rangeToReplace.from.line + replacementLines.length - 1,
            ch: replacementLines.length === 1
                ? rangeToReplace.from.ch + replacementText.length
                : replacementLines[replacementLines.length - 1].length
        });

        this.createNoteInBackground(cleanName, view);
    }

    async createNoteInBackground(cleanName, view) {
        try {
            let targetFolderPath = '';

            if (this.settings.folderOption === 'same_folder') {
                // Prende la cartella esatta del file aperto al momento
                const currentFile = view ? view.file : this.app.workspace.getActiveFile();
                if (currentFile && currentFile.parent) {
                    targetFolderPath = currentFile.parent.path;
                }
            } else if (this.settings.folderOption === 'custom_folder') {
                targetFolderPath = this.settings.customFolderPath.trim();
            }

            // Pulisce e controlla il percorso (esclude '/' se è la root)
            if (targetFolderPath === '/') targetFolderPath = '';

            // Se è definita una cartella personalizzata, la crea se non esiste
            if (targetFolderPath.length > 0) {
                const folderExists = await this.app.vault.adapter.exists(targetFolderPath);
                if (!folderExists) {
                    await this.app.vault.createFolder(targetFolderPath);
                }
            }

            const fullPath = normalizePath(
                targetFolderPath ? `${targetFolderPath}/${cleanName}.md` : `${cleanName}.md`
            );

            // Verifica che la nota non esista già nel vault
            const fileExists = this.app.vault.getAbstractFileByPath(fullPath) || 
                               this.app.metadataCache.getFirstLinkpathDest(cleanName, '');

            if (!fileExists) {
                await this.app.vault.create(fullPath, '');
                new Notice(`Nota "${cleanName}" creata.`);
            }
        } catch (error) {
            console.error("[MarkAndLink] Errore creazione file:", error);
            new Notice(`Errore durante la creazione della nota "${cleanName}"`);
        }
    }
};

// Interfaccia delle Impostazioni
class MarkAndLinkSettingTab extends PluginSettingTab {
    constructor(app, plugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display() {
        const { containerEl } = this;
        containerEl.empty();

        containerEl.createEl('h2', { text: 'Impostazioni Mark & Link' });

        new Setting(containerEl)
            .setName('Dove salvare le nuove note')
            .setDesc('Scegli dove posizionare i file generati dalle scorciatoie.')
            .addDropdown(dropdown => dropdown
                .addOption('same_folder', 'Stessa cartella del file corrente')
                .addOption('custom_folder', 'Cartella personalizzata')
                .setValue(this.plugin.settings.folderOption)
                .onChange(async (value) => {
                    this.plugin.settings.folderOption = value;
                    await this.plugin.saveSettings();
                    this.display(); // Rinfresca la vista per mostrare/nascondere il campo cartella
                }));

        if (this.plugin.settings.folderOption === 'custom_folder') {
            new Setting(containerEl)
                .setName('Percorso cartella personalizzata')
                .setDesc('Inserisci il percorso relativo (es. "Risorse/Note" oppure "Inbox"). Verrà creata automaticamente se non esiste.')
                .addText(text => text
                    .setPlaceholder('Es: Note/MieNote')
                    .setValue(this.plugin.settings.customFolderPath)
                    .onChange(async (value) => {
                        this.plugin.settings.customFolderPath = value;
                        await this.plugin.saveSettings();
                    }));
        }
    }
}
