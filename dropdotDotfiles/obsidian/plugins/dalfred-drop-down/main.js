const { Plugin } = require('obsidian');

module.exports = class DAlfredDropDownPlugin extends Plugin {
  async onload() {
    console.log('Loading dAlfred drop down Plugin');
    
    // Inject styles
    const style = document.createElement('style');
    style.id = 'alfred-shortcuts-style';
    style.innerHTML = `
        .alfred-shortcut {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            background-color: var(--background-secondary-alt);
            color: var(--text-muted);
            border-radius: 4px;
            padding: 1px 5px;
            font-size: 0.75em;
            font-family: var(--font-monospace);
            margin-left: 6px;
            flex-shrink: 0;
            border: 1px solid var(--background-modifier-border);
            min-width: 28px;
            pointer-events: none;
            user-select: none;
        }
        /* Ensure suggestion items can host multiple flairs on the right */
        .suggestion-item, .menu-item {
            display: flex !important;
            align-items: center !important;
        }
        .suggestion-content, .menu-item-title {
            flex-grow: 1;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
    `;
    document.head.appendChild(style);

    // Alfred-style shortcuts for command palette / suggest modals / native menus / autocomplete
    // We must use native addEventListener with capture=true to intercept before input handlers
    this._alfredKeydownHandler = (evt) => {
      const isDigit1to9 = evt.key >= '1' && evt.key <= '9';
      const isDigit0 = evt.key === '0';
      if ((evt.metaKey || evt.ctrlKey) && (isDigit1to9 || isDigit0)) {
        const index = isDigit0 ? 9 : parseInt(evt.key) - 1;
        const activeEl = document.activeElement;
        const inputFocused = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA');

        // 1. Try Tag Studio autocomplete (Capture phase)
        if (inputFocused) {
          const autoMenus = Array.from(document.querySelectorAll('.tagstudio-autocomplete-menu'));
          let targetItem = null;
          for (let mi = autoMenus.length - 1; mi >= 0; mi--) {
            const autoMenu = autoMenus[mi];
            if (autoMenu.style.display === 'none' || autoMenu.offsetParent === null) continue;
            const autoItems = Array.from(autoMenu.querySelectorAll('.tagstudio-autocomplete-item'))
              .filter(item => item.style.display !== 'none');
            if (autoItems.length > 0 && index < autoItems.length) {
              targetItem = autoItems[index];
              break;
            }
          }
          
          if (targetItem) {
            evt.preventDefault();
            evt.stopImmediatePropagation();
            targetItem.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
            return;
          }
        }

        // 1b. Try Calendar jump dropdown (uses mousedown handlers)
        if (inputFocused) {
          const jumpMenus = Array.from(document.querySelectorAll('.calendar-jump-autocomplete'));
          for (let ji = jumpMenus.length - 1; ji >= 0; ji--) {
            const jumpMenu = jumpMenus[ji];
            if (jumpMenu.style.display === 'none' || jumpMenu.offsetParent === null) continue;
            const jumpItems = Array.from(jumpMenu.querySelectorAll('.calendar-jump-item'))
              .filter(item => item.style.display !== 'none');
            if (jumpItems.length > 0 && index < jumpItems.length) {
              evt.preventDefault();
              evt.stopImmediatePropagation();
              jumpItems[index].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
              return;
            }
          }
        }

        // 2. Try Native Obsidian Dropdown Menus (.menu)
        const menus = Array.from(document.querySelectorAll('.menu'));
        if (menus.length > 0) {
          const activeMenu = menus[menus.length - 1];
          const menuItems = Array.from(activeMenu.querySelectorAll('.menu-item'))
            .filter(item => !item.classList.contains('menu-item-separator') && item.style.display !== 'none');
          
          if (menuItems[index]) {
            evt.preventDefault();
            evt.stopImmediatePropagation();
            menuItems[index].click();
            return;
          }
        }

        // 3. Try Command Palette / Suggest Modals / Search Suggestions (.prompt or .suggestion-container)
        const containers = document.querySelectorAll('.prompt, .suggestion-container');
        for (const container of Array.from(containers)) {
          const suggestions = Array.from(container.querySelectorAll('.suggestion-item'))
            .filter(item => item.style.display !== 'none');
          if (suggestions[index]) {
            evt.preventDefault();
            evt.stopImmediatePropagation();
            suggestions[index].click();
            return;
          }
        }
      }
    };
    // Use window and capture phase to intercept before Obsidian's hotkey manager
    window.addEventListener('keydown', this._alfredKeydownHandler, true);

    // Visual labels for Alfred-style shortcuts
    const updateSuggestionLabels = () => {
      // Prompt/Suggest Modals / Search Suggestions
      const containers = document.querySelectorAll('.prompt, .suggestion-container');
      if (containers.length > 0) {
        this.observer.disconnect();
        containers.forEach(container => {
          const suggestions = Array.from(container.querySelectorAll('.suggestion-item'))
              .filter(item => item.style.display !== 'none');
          
          if (suggestions.length > 0) {
            suggestions.forEach((item, index) => {
              if (index >= 10) {
                const existing = item.querySelector('.alfred-shortcut');
                if (existing) existing.remove();
                return;
              }
              
              let alfredLabel = item.querySelector('.alfred-shortcut');
              if (!alfredLabel) {
                alfredLabel = document.createElement('div');
                alfredLabel.className = 'alfred-shortcut suggestion-flair';
                item.appendChild(alfredLabel);
              }
              alfredLabel.textContent = `⌘${index === 9 ? 0 : index + 1}`;
            });
          }
        });
        this.observer.observe(document.body, { childList: true, subtree: true });
      }

      // Native Menus
      const menus = document.querySelectorAll('.menu');
      if (menus.length > 0) {
        this.observer.disconnect();
        menus.forEach(menu => {
          const menuItems = Array.from(menu.querySelectorAll('.menu-item'))
            .filter(item => !item.classList.contains('menu-item-separator') && item.style.display !== 'none');
            
          menuItems.forEach((item, index) => {
            if (index >= 10) {
              const existing = item.querySelector('.alfred-shortcut');
              if (existing) existing.remove();
              return;
            }
            
            let alfredLabel = item.querySelector('.alfred-shortcut');
            if (!alfredLabel) {
              alfredLabel = document.createElement('div');
              alfredLabel.className = 'alfred-shortcut menu-flair';
              
              const titleEl = item.querySelector('.menu-item-title');
              if (titleEl) {
                  titleEl.style.flexGrow = '1';
              }

              item.appendChild(alfredLabel);
            }
            alfredLabel.textContent = `⌘${index === 9 ? 0 : index + 1}`;
          });
        });
        this.observer.observe(document.body, { childList: true, subtree: true });
      }

      // Tag Studio Autocomplete Menus
      const autoMenus = document.querySelectorAll('.tagstudio-autocomplete-menu');
      if (autoMenus.length > 0) {
        this.observer.disconnect();
        autoMenus.forEach(menu => {
          if (menu.style.display === 'none') return;
          
          const autoItems = Array.from(menu.querySelectorAll('.tagstudio-autocomplete-item'))
            .filter(item => item.style.display !== 'none');
            
          autoItems.forEach((item, index) => {
            if (index >= 10) {
              const existing = item.querySelector('.alfred-shortcut');
              if (existing) existing.remove();
              return;
            }
            
            let alfredLabel = item.querySelector('.alfred-shortcut');
            if (!alfredLabel) {
              alfredLabel = document.createElement('div');
              alfredLabel.className = 'alfred-shortcut suggestion-flair';
              item.appendChild(alfredLabel);
            }
            alfredLabel.textContent = `⌘${index === 9 ? 0 : index + 1}`;
          });
        });
        this.observer.observe(document.body, { childList: true, subtree: true });
      }
    };

    this.observer = new MutationObserver(() => {
      updateSuggestionLabels();
    });

    this.observer.observe(document.body, { childList: true, subtree: true });
  }

  onunload() {
    console.log('Unloading dAlfred drop down Plugin');
    if (this._alfredKeydownHandler) {
      window.removeEventListener('keydown', this._alfredKeydownHandler, true);
      this._alfredKeydownHandler = null;
    }
    if (this.observer) {
      this.observer.disconnect();
    }
    const style = document.getElementById('alfred-shortcuts-style');
    if (style) style.remove();
  }
};
