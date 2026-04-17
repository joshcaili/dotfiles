// @ts-nocheck

(function() {
    // @ts-ignore
    const vscode = acquireVsCodeApi();

    // Global state
    let plistTree = [];
    let spreadsheetData = [];
    let selectedRowElement = null;
    let selectedRowIndex = -1;
    let selectedPath = null;
    let currentSpreadsheetCell = null;
    let contextMenu = null;
    const requestResolvers = new Map();
    let requestCounter = 0;
    let lastFocusedColumn = 0;
    const collapsedPaths = new Set();
    let hasUnsavedChanges = false;
    let isSourceViewVisible = false;
    let pendingSourceToggle = false;
    // Search state
    /** @type {HTMLDivElement | null} */
    let searchPanel = null;
    /** @type {HTMLInputElement | null} */
    let searchInput = null;
    /** @type {HTMLButtonElement | null} */
    let searchCloseBtn = null;
    /** @type {HTMLButtonElement | null} */
    let searchPrevBtn = null;
    /** @type {HTMLButtonElement | null} */
    let searchNextBtn = null;
    /** @type {HTMLDivElement | null} */
    let searchCountEl = null;
    /** @type {string} */
    let searchQuery = '';
    /** @type {Array<{rowIndex:number, matches:Array<{col:number, cell:HTMLElement}>}>} */
    let searchMatches = [];
    /** @type {number} */
    let currentMatchIndex = -1;

    // DOM elements
    const spreadsheetContainer = document.getElementById('spreadsheet-container');
    const addBtn = document.getElementById('addBtn');
    const refreshBtn = document.getElementById('refreshBtn');
    const errorMessage = document.getElementById('errorMessage');
    const dirtyIndicator = document.getElementById('dirtyIndicator');
    const dirtyIndicatorText = dirtyIndicator ? dirtyIndicator.querySelector('.status-text') : null;
    const toggleSourceBtn = document.getElementById('toggleSourceBtn');

    // Event listeners
    addBtn?.addEventListener('click', addNewRow);
    refreshBtn?.addEventListener('click', refreshData);
    toggleSourceBtn?.addEventListener('click', () => {
        if (pendingSourceToggle) {
            return;
        }
        pendingSourceToggle = true;
        /** @type {HTMLButtonElement | null} */
        // @ts-ignore - dynamic element might be a button
        const btnEl = toggleSourceBtn;
        if (btnEl) btnEl.disabled = true;
        vscode.postMessage({
            type: 'toggleSource',
            data: {
                target: !isSourceViewVisible
            }
        });
    });

    // Message handling
    window.addEventListener('message', event => {
        const message = event.data;
        switch (message.type) {
            case 'update':
                updateTable(Array.isArray(message.data) ? message.data : []);
                if (Object.prototype.hasOwnProperty.call(message, 'dirty')) {
                    updateDirtyState(Boolean(message.dirty));
                }
                hideError();
                break;
            case 'error':
                showError(message.message);
                break;
            case 'inputResponse':
            case 'confirmResponse':
                resolveRequest(message.data);
                break;
            case 'dirtyState':
                updateDirtyState(Boolean(message.dirty));
                break;
            case 'sourceState':
                applySourceState(Boolean(message.active));
                break;
        }
    });

    // Initialize
    initializeContextMenu();
    initializeSearchUI();
    vscode.postMessage({ type: 'ready' });

    /**
     * @param {Array<any>} flatData
     * @returns {HTMLTableElement}
     */
    function createSpreadsheetTable(flatData) {
        const table = document.createElement('table');
        table.className = 'custom-spreadsheet';
        table.setAttribute('tabindex', '0');
        
        // Create header with resizable columns
        const thead = document.createElement('thead');
        const headerRow = document.createElement('tr');
        
        // Key header
        const keyHeader = document.createElement('th');
        keyHeader.className = 'spreadsheet-header resizable';
        keyHeader.style.width = '250px';
        keyHeader.innerHTML = `
            <div class="header-content">Key</div>
            <div class="column-resizer" data-column="0"></div>
        `;
        
        // Type header  
        const typeHeader = document.createElement('th');
        typeHeader.className = 'spreadsheet-header resizable';
        typeHeader.style.width = '120px';
        typeHeader.innerHTML = `
            <div class="header-content">Type</div>
            <div class="column-resizer" data-column="1"></div>
        `;
        
        // Value header
        const valueHeader = document.createElement('th');
        valueHeader.className = 'spreadsheet-header resizable';
        valueHeader.style.width = 'auto';
        valueHeader.innerHTML = `
            <div class="header-content">Value</div>
            <div class="column-resizer" data-column="2"></div>
        `;
        
        headerRow.appendChild(keyHeader);
        headerRow.appendChild(typeHeader);
        headerRow.appendChild(valueHeader);
        thead.appendChild(headerRow);
        table.appendChild(thead);
        
        // Create body
        const tbody = document.createElement('tbody');
        
    flatData.forEach((item, index) => {
            const row = document.createElement('tr');
            row.className = 'spreadsheet-row';
            row.dataset.itemPath = JSON.stringify(item.path);
            row.dataset.rowIndex = index.toString();
            row.dataset.pathKey = item.pathKey;
            
            const indentLevel = Math.max(0, item.level || 0);
            const keyText = item.key || (typeof item.arrayIndex === 'number' ? `[${item.arrayIndex}]` : '');
            const isContainer = item.value && (item.value.type === 'dict' || item.value.type === 'array');
            const isCollapsed = Boolean(item.collapsed);
            const displayType = getDisplayType(item.value);
            
            // Key cell
            const keyCell = document.createElement('td');
            keyCell.className = 'spreadsheet-cell key-cell';
            keyCell.dataset.column = '0';
            keyCell.dataset.row = index.toString();
            keyCell.dataset.field = 'key';
            keyCell.tabIndex = 0;

            const keyWrapper = document.createElement('div');
            keyWrapper.className = 'key-cell-wrapper';
            keyWrapper.style.paddingLeft = `${indentLevel * 16}px`;

            if (isContainer) {
                const toggleIcon = document.createElement('span');
                toggleIcon.className = `expand-toggle ${isCollapsed ? 'collapsed' : 'expanded'}`;
                toggleIcon.setAttribute('role', 'button');
                toggleIcon.setAttribute('aria-label', isCollapsed ? 'Expand item' : 'Collapse item');
                toggleIcon.innerHTML = isCollapsed ? '▸' : '▾';
                toggleIcon.addEventListener('click', (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    toggleContainerAtRow(index);
                });
                keyWrapper.appendChild(toggleIcon);
            } else {
                const toggleSpacer = document.createElement('span');
                toggleSpacer.className = 'expand-toggle placeholder';
                toggleSpacer.innerHTML = '&nbsp;';
                keyWrapper.appendChild(toggleSpacer);
            }

            const keyContent = document.createElement('span');
            keyContent.className = 'cell-content';
            keyContent.textContent = keyText;
            keyWrapper.appendChild(keyContent);

            keyCell.appendChild(keyWrapper);
            if (item.isArrayItem) {
                keyCell.classList.add('non-editable');
            }

            // Type cell
            const typeCell = document.createElement('td');
            typeCell.className = `spreadsheet-cell type-cell ${isContainer ? 'container-type' : 'editable-type'} type-${displayType}`;
            typeCell.dataset.column = '1';
            typeCell.dataset.row = index.toString();
            typeCell.dataset.field = 'type';
            typeCell.tabIndex = 0;
            typeCell.innerHTML = `<div class="cell-content">${escapeHtml(displayType)}</div>`;
            
            // Value cell  
            const valueCell = document.createElement('td');
            valueCell.className = `spreadsheet-cell value-cell ${isContainer ? 'container-cell' : 'editable-cell'} type-${displayType}`;
            valueCell.dataset.column = '2';
            valueCell.dataset.row = index.toString();
            valueCell.dataset.field = 'value';
            valueCell.tabIndex = 0;
            valueCell.innerHTML = `<div class="cell-content">${escapeHtml(getDisplayValue(item.value))}</div>`;
            
            row.appendChild(keyCell);
            row.appendChild(typeCell);
            row.appendChild(valueCell);
            tbody.appendChild(row);
        });
        
        table.appendChild(tbody);
        return table;
    }

    /** @param {HTMLTableElement} table */
    function setupSpreadsheetEventListeners(table) {
        const cells = table.querySelectorAll('.spreadsheet-cell');
        
        cells.forEach(cell => {
            /** @type {HTMLElement} */
            const el = /** @type {any} */ (cell);
            el.addEventListener('keydown', handleSpreadsheetKeydown);
            el.addEventListener('focus', handleSpreadsheetFocus);
            el.addEventListener('blur', handleSpreadsheetBlur);
            
            // Handle click events differently for type cells vs other cells
            if (cell.classList.contains('editable-type')) {
                // For type cells, single click should start editing
                el.addEventListener('click', (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    el.focus();
                    startEditingCell(el);
                });
            } else {
                // For other cells, single click focuses, double click edits
                el.addEventListener('dblclick', () => startEditingCell(el));
                el.addEventListener('click', () => {
                    el.focus();
                });
            }
        });
        
        // Setup column resizing
        setupColumnResizing(table);
        
        // Setup context menu for spreadsheet
        table.addEventListener('contextmenu', handleSpreadsheetContextMenu);
    }

    /** @param {HTMLTableElement} table */
    function setupColumnResizing(table) {
        const resizers = table.querySelectorAll('.column-resizer');
        
        resizers.forEach(resizer => {
            let isResizing = false;
            let startX = 0;
            let startWidth = 0;
            /** @type {HTMLTableCellElement | null} */
            let column = null;
            
            resizer.addEventListener('mousedown', (e) => {
                isResizing = true;
                const me = /** @type {MouseEvent} */ (e);
                startX = me.clientX;
                column = /** @type {HTMLTableCellElement | null} */ (resizer.closest('th'));
                if (column && document.defaultView) {
                    startWidth = parseInt(document.defaultView.getComputedStyle(column).width, 10);
                }
                
                e.preventDefault();
                document.body.style.cursor = 'col-resize';
            });
            
            document.addEventListener('mousemove', (e) => {
                if (!isResizing) return;
                
                const width = startWidth + e.clientX - startX;
                if (width > 50) { // Minimum column width
                    if (column) column.style.width = `${width}px`;
                    
                    // Update all cells in this column
                    const columnIndex = /** @type {HTMLElement} */ (resizer).dataset.column;
                    const cells = table.querySelectorAll(`[data-column="${columnIndex}"]`);
                    cells.forEach(cell => {
                        /** @type {HTMLElement} */ (cell).style.width = `${width}px`;
                    });
                }
            });
            
            document.addEventListener('mouseup', () => {
                if (isResizing) {
                    isResizing = false;
                    document.body.style.cursor = '';
                }
            });
        });
    }

    /** @param {MouseEvent} event */
    /** @param {MouseEvent} event */
    function handleSpreadsheetContextMenu(event) {
        event.preventDefault();
        
        // Find the cell that was right-clicked
        const target = /** @type {HTMLElement} */ (event.target);
        const cell = target ? target.closest('.spreadsheet-cell') : null;
        if (!cell) return;
        
    const rowIndex = cell ? Number((/** @type {HTMLElement} */ (cell)).dataset.row) : -1;
        const rowEntry = spreadsheetData[rowIndex];
        if (!rowEntry) return;

        selectSpreadsheetRowByIndex(rowIndex);
        showContextMenu(event, rowEntry);
    }

    /** @param {KeyboardEvent} event */
    /** @param {KeyboardEvent} event */
    function handleSpreadsheetKeydown(event) {
        const target = event.target;
        if (!(target instanceof HTMLElement)) return;

        // Find the containing cell if target is an input/select or inside one
        let currentCell = target;
        if (target.tagName === 'INPUT' || target.tagName === 'SELECT') {
            currentCell = target.closest('.spreadsheet-cell');
        } else if (!target.classList.contains('spreadsheet-cell')) {
            // If target is not a cell and not an input/select, find the parent cell
            currentCell = target.closest('.spreadsheet-cell');
        }

        if (!currentCell) return;

        const row = parseInt(currentCell.dataset.row || '-1');
        const col = parseInt(currentCell.dataset.column || '-1');

    /** @type {any} */
    const entry = spreadsheetData ? spreadsheetData[row] : null;
        const isContainerCell = entry?.isContainer && col === 0;

        // Check if we're in editing mode (input/select element is active)
        const isEditingElement = target.tagName === 'INPUT' || target.tagName === 'SELECT';
        const isEditing = isEditingElement && document.activeElement === target;

        // If we're editing, allow arrow keys to work normally in the input/select
        if (isEditing) {
            // Only handle specific keys that should still work during editing
            if (event.key === 'Escape') {
                event.preventDefault();
                currentCell.blur();
            }
            // For all other keys during editing, let them handle naturally
            return;
        }

        switch (event.key) {
            case 'ArrowUp':
                event.preventDefault();
                moveVertical(row, col, -1);
                break;
            case 'ArrowDown':
                event.preventDefault();
                moveVertical(row, col, 1);
                break;
            case 'ArrowLeft':
                if (col === 0 && entry?.isContainer && !isEntryCollapsed(entry)) {
                    event.preventDefault();
                    toggleContainerEntry(entry);
                } else {
                    event.preventDefault();
                    moveHorizontal(row, col, -1);
                }
                break;
            case 'ArrowRight':
                if (col === 0 && entry?.isContainer && isEntryCollapsed(entry)) {
                    event.preventDefault();
                    toggleContainerEntry(entry);
                } else {
                    event.preventDefault();
                    moveHorizontal(row, col, 1);
                }
                break;
            case 'Tab':
                event.preventDefault();
                moveHorizontal(row, col, event.shiftKey ? -1 : 1, true);
                break;
            case 'Enter':
                event.preventDefault();
                if (isContainerCell) {
                    toggleContainerEntry(entry);
                } else if (currentCell.classList.contains('editable-cell') || currentCell.classList.contains('editable-type')) {
                    startEditingCell(currentCell);
                }
                break;
            case ' ':
                if (isContainerCell) {
                    event.preventDefault();
                    toggleContainerEntry(entry);
                }
                break;
            case 'Escape':
                event.preventDefault();
                currentCell.blur();
                break;
        }
    }

    /** @param {number} targetRow @param {number} targetCol */
    function navigateToCell(targetRow, targetCol) {
        if (targetRow < 0 || targetRow >= spreadsheetData.length) {
            return;
        }
        if (targetCol < 0 || targetCol > 2) {
            return;
        }
        const targetCell = document.querySelector(`[data-row="${targetRow}"][data-column="${targetCol}"]`);
        if (targetCell) {
            if (targetCell instanceof HTMLElement) targetCell.focus();
        }
    }

    /** @param {number} row @param {number} col @param {number} delta */
    function moveVertical(row, col, delta) {
        let nextRow = row + delta;
        if (nextRow < 0) {
            nextRow = 0;
        }
        if (nextRow >= spreadsheetData.length) {
            nextRow = spreadsheetData.length - 1;
        }
        if (nextRow !== row) {
            navigateToCell(nextRow, col);
        }
    }

    /** @param {number} row @param {number} col @param {number} delta @param {boolean} [allowWrap] */
    function moveHorizontal(row, col, delta, allowWrap = false) {
        let nextRow = row;
        let nextCol = col + delta;

        if (allowWrap) {
            while (true) {
                if (nextCol < 0) {
                    nextRow -= 1;
                    nextCol = 2;
                } else if (nextCol > 2) {
                    nextRow += 1;
                    nextCol = 0;
                } else {
                    break;
                }

                if (nextRow < 0 || nextRow >= spreadsheetData.length) {
                    return;
                }
            }
        }

        if (nextRow < 0 || nextRow >= spreadsheetData.length) {
            return;
        }
        if (nextCol < 0 || nextCol > 2) {
            return;
        }
        navigateToCell(nextRow, nextCol);
    }

    /** @param {number} rowIndex */
    function toggleContainerAtRow(rowIndex) {
    const entry = spreadsheetData ? spreadsheetData[rowIndex] : null;
        toggleContainerEntry(entry);
    }

    /** @param {any} entry */
    function toggleContainerEntry(entry) {
        if (!entry || !entry.isContainer) {
            return;
        }
        const pathKey = entry.pathKey || getPathKey(entry.path);
        if (collapsedPaths.has(pathKey)) {
            collapsedPaths.delete(pathKey);
        } else {
            collapsedPaths.add(pathKey);
        }
        selectedPath = [...entry.path];
        renderSpreadsheet();
    }

    /** @param {any} entry */
    function isEntryCollapsed(entry) {
        if (!entry || !entry.isContainer) {
            return false;
        }
        const pathKey = entry.pathKey || getPathKey(entry.path);
        return collapsedPaths.has(pathKey);
    }

    /** @param {number} rowIndex */
    function selectSpreadsheetRowByIndex(rowIndex) {
        if (Number.isNaN(rowIndex) || rowIndex < 0 || rowIndex >= spreadsheetData.length) {
            return;
        }

        if (selectedRowElement && selectedRowElement instanceof HTMLElement) {
            selectedRowElement.classList.remove('selected-row');
        }

        const rowElement = document.querySelector(`.spreadsheet-row[data-row-index="${rowIndex}"]`);
        if (rowElement) {
            rowElement.classList.add('selected-row');
            selectedRowElement = rowElement;
            selectedRowIndex = rowIndex;
            const entry = spreadsheetData ? spreadsheetData[rowIndex] : null;
            selectedPath = entry ? [...entry.path] : null;
        }
    }

    /** @param {FocusEvent} event */
    function handleSpreadsheetFocus(event) {
        const cell = event.target;
    const rowIndex = cell instanceof HTMLElement ? Number(cell.dataset.row) : -1;
    lastFocusedColumn = cell instanceof HTMLElement ? (Number(cell.dataset.column) || 0) : 0;

        document.querySelectorAll('.spreadsheet-cell.selected').forEach(selected => {
            selected.classList.remove('selected');
        });

    if (cell instanceof HTMLElement) cell.classList.add('selected');
        currentSpreadsheetCell = cell;
        selectSpreadsheetRowByIndex(rowIndex);
    }

    /** @param {FocusEvent} event */
    function handleSpreadsheetBlur(event) {
        if (event.target && event.target instanceof HTMLElement) {
            event.target.classList.remove('selected');
        }
    }

    /** @param {HTMLElement} cell */
    function startEditingCell(cell) {
        if (cell.classList.contains('container-cell') || cell.classList.contains('container-type') || cell.classList.contains('non-editable')) {
            return; // Don't edit container cells
        }
        
    const cellContentNode = cell.querySelector('.cell-content');
    const originalValue = (cellContentNode && cellContentNode.textContent) ? cellContentNode.textContent : '';
        const isTypeCell = cell.classList.contains('type-cell');
    const rowIndex = parseInt(cell.dataset.row || '-1');
    const rowEl = cell.closest('.spreadsheet-row');
    const itemPath = rowEl && rowEl instanceof HTMLElement ? JSON.parse(rowEl.dataset.itemPath || '[]') : [];
        
        if (isTypeCell) {
            // Create type selector for type cells
            const select = document.createElement('select');
            select.style.cssText = 'width: 100%; border: none; padding: 4px; background-color: var(--vscode-input-background); color: var(--vscode-input-foreground); font-family: inherit; font-size: inherit;';
            
            const types = ['string', 'integer', 'real', 'boolean', 'date', 'data', 'dict', 'array'];
            types.forEach(type => {
                const option = document.createElement('option');
                option.value = type;
                option.textContent = type;
                if (type === originalValue) {
                    option.selected = true;
                }
                select.appendChild(option);
            });
            
            cell.innerHTML = '';
            cell.appendChild(select);
            
            // Prevent immediate blur by using setTimeout
            setTimeout(() => {
                select.focus();
            }, 10);
            
            let isFinishing = false;
            
            function finishTypeEdit() {
                if (isFinishing) return;
                isFinishing = true;
                
                const newType = select.value;
                cell.innerHTML = `<div class="cell-content">${escapeHtml(newType)}</div>`;
                
                // Send type change to extension if value changed
                if (newType !== originalValue) {
                    sendSpreadsheetEdit(itemPath, 'type', newType, originalValue);
                }
            }
            
            select.addEventListener('change', finishTypeEdit);
            select.addEventListener('blur', (e) => {
                // More robust blur handling - check if click is on the select itself
                setTimeout(() => {
                    // If the active element is still our select, don't close
                    if (document.activeElement === select) {
                        return;
                    }
                    // If the click is within the select element, don't close
                    if (select.contains(document.activeElement)) {
                        return;
                    }
                    // Only close if we're really losing focus to something else
                    finishTypeEdit();
                }, 100);
            });
            
            // Prevent clicks on the select from bubbling up
            select.addEventListener('click', (e) => {
                e.stopPropagation();
            });
            
            // Prevent mousedown on the select from causing focus issues
            select.addEventListener('mousedown', (e) => {
                e.stopPropagation();
            });
            select.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    finishTypeEdit();
                    // Navigate to next cell
                    const nextCell = document.querySelector(`[data-row="${rowIndex}"][data-column="2"]`);
                    if (nextCell instanceof HTMLElement) nextCell.focus();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    isFinishing = true;
                    cell.innerHTML = `<div class="cell-content">${escapeHtml(originalValue)}</div>`;
                    cell.focus();
                }
            });
        } else {
            // Create text input for value and key cells
            const input = document.createElement('input');
            input.type = 'text';
            input.value = originalValue;
            input.style.cssText = 'width: 100%; border: none; padding: 4px; background-color: var(--vscode-input-background); color: var(--vscode-input-foreground); font-family: inherit; font-size: inherit;';
            
            const isKeyCell = cell.dataset.field === 'key';
            const originalKeyWrapper = isKeyCell ? cell.querySelector('.key-cell-wrapper') : null;
            const keyContentElement = originalKeyWrapper ? originalKeyWrapper.querySelector('.cell-content') : null;

            if (isKeyCell && keyContentElement) {
                // For key cells, keep the wrapper (so the toggle stays intact)
                keyContentElement.innerHTML = '';
                keyContentElement.appendChild(input);
            } else {
                // For value cells, replace content normally
                cell.innerHTML = '';
                cell.appendChild(input);
            }

            let isFinishing = false;

            const cleanup = () => {
                input.removeEventListener('blur', handleInputBlur);
                input.removeEventListener('keydown', handleInputKeydown);
            };

            /** @param {string} value */
            const renderDisplayValue = (value) => {
                if (isKeyCell && keyContentElement) {
                    keyContentElement.textContent = value;
                } else {
                    cell.innerHTML = `<div class="cell-content" style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(value)}</div>`;
                }
            };

            const sendChangeIfNeeded = (value) => {
                if (value !== originalValue) {
                    const field = isKeyCell ? 'key' : 'value';
                    sendSpreadsheetEdit(itemPath, field, value, originalValue);
                }
            };

            const finishEditing = ({ commit, targetCell = null, skipFocus = false } = {}) => {
                if (isFinishing) {
                    return;
                }
                isFinishing = true;
                cleanup();

                const finalValue = commit ? input.value : originalValue;
                renderDisplayValue(finalValue);

                if (commit) {
                    sendChangeIfNeeded(finalValue);
                }

                if (!skipFocus) {
                    const focusTarget = targetCell || cell;
                    if (focusTarget) {
                        requestAnimationFrame(() => {
                            focusTarget.focus();
                        });
                    }
                }
            };

            const handleInputBlur = () => {
                finishEditing({ commit: true, skipFocus: true });
            };

            const handleInputKeydown = (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    const column = cell.dataset.column;
                    const nextCell = document.querySelector(`[data-row="${rowIndex + 1}"][data-column="${column}"]`);
                    finishEditing({ commit: true, targetCell: nextCell || null });
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    finishEditing({ commit: false });
                }
            };

            input.addEventListener('blur', handleInputBlur);
            input.addEventListener('keydown', handleInputKeydown);

            requestAnimationFrame(() => {
                input.focus();
                const length = input.value.length;
                try {
                    input.setSelectionRange(length, length);
                } catch (err) {
                    // Some inputs might not support setSelectionRange
                }
            });
        }
    }

    function sendSpreadsheetEdit(itemPath, field, newValue, oldValue) {
        // Send edit to VS Code extension
        vscode.postMessage({
            type: 'spreadsheet-edit',
            data: {
                path: itemPath,
                field: field,
                value: newValue,
                oldValue: oldValue
            }
        });
    }

    function flattenTreeForSpreadsheet(items, result = [], level = 0) {
        items.forEach(item => {
            const entry = {
                item,
                key: item.key,
                value: item.value,
                path: Array.isArray(item.path) ? [...item.path] : [],
                level,
                arrayIndex: item.arrayIndex,
                isArrayItem: Boolean(item.isArrayItem)
            };

            const pathKey = getPathKey(entry.path);
            const isContainer = item.value && (item.value.type === 'dict' || item.value.type === 'array');
            const isCollapsed = isContainer && collapsedPaths.has(pathKey);

            entry.isContainer = isContainer;
            entry.pathKey = pathKey;
            entry.collapsed = isCollapsed;

            result.push(entry);

            if (isContainer && !isCollapsed && item.children && item.children.length > 0) {
                flattenTreeForSpreadsheet(item.children, result, level + 1);
            }
        });

        return result;
    }

    function getDisplayValue(value) {
        if (!value) return '';

        switch (value.type) {
            case 'string':
            case 'data':
                return String(value.value ?? '');
            case 'number':
                if (typeof value.value === 'number' && Number.isFinite(value.value)) {
                    return value.value.toString();
                }
                return Number(value.value ?? 0).toString();
            case 'boolean':
                return value.value ? 'true' : 'false';
            case 'date':
                if (value.value instanceof Date) {
                    return value.value.toISOString();
                }
                return String(value.value ?? '');
            case 'array': {
                const children = getContainerChildren(value);
                const length = children ? children.length : 0;
                return `Array (${length} item${length === 1 ? '' : 's'})`;
            }
            case 'dict': {
                const children = getContainerChildren(value);
                const length = children ? children.length : 0;
                return `Dictionary (${length} item${length === 1 ? '' : 's'})`;
            }
            default:
                return '';
        }
    }

    function getDisplayType(value) {
        if (!value) return 'unknown';
        if (value.type === 'number') {
            const subtype = value.metadata?.numberSubtype;
            if (subtype === 'integer') {
                return 'integer';
            }
            if (subtype === 'real') {
                return 'real';
            }
            return Number.isInteger(value.value) ? 'integer' : 'real';
        }
        return value.type;
    }

    function getContainerChildren(value) {
        if (!value || (value.type !== 'array' && value.type !== 'dict')) {
            return null;
        }
        const raw = value.value;
        if (Array.isArray(raw)) {
            return raw;
        }
        if (raw && typeof raw === 'object' && 'children' in raw) {
            return raw.children;
        }
        return null;
    }

    // =============================================================================
    // TREE MODE IMPLEMENTATION
    // =============================================================================

    function updateTable(data) {
        plistTree = Array.isArray(data) ? data : [];
        renderSpreadsheet();
    }

    function updateDirtyState(isDirty) {
        if (!dirtyIndicator || !dirtyIndicatorText) {
            return;
        }
        const nextState = Boolean(isDirty);
        if (hasUnsavedChanges === nextState) {
            dirtyIndicatorText.textContent = nextState ? 'Unsaved changes' : 'All changes saved';
            return;
        }
        hasUnsavedChanges = nextState;
        dirtyIndicator.classList.remove('dirty', 'clean');
        dirtyIndicator.classList.add(hasUnsavedChanges ? 'dirty' : 'clean');
        dirtyIndicatorText.textContent = hasUnsavedChanges ? 'Unsaved changes' : 'All changes saved';
    }

    function applySourceState(active) {
        isSourceViewVisible = Boolean(active);
        pendingSourceToggle = false;
        if (!toggleSourceBtn) {
            return;
        }
        toggleSourceBtn.disabled = false;
        toggleSourceBtn.classList.toggle('toggle-source-active', isSourceViewVisible);
        toggleSourceBtn.setAttribute('aria-pressed', isSourceViewVisible ? 'true' : 'false');
        toggleSourceBtn.textContent = isSourceViewVisible ? 'Close Source' : 'View Source';
    }

    function renderSpreadsheet() {
        if (!spreadsheetContainer) {
            console.error('Spreadsheet container not found');
            return;
        }

        const previousPath = selectedPath ? [...selectedPath] : null;
        const previousColumn = lastFocusedColumn;

        spreadsheetData = flattenTreeForSpreadsheet(plistTree, []);
        selectedRowElement = null;
        selectedRowIndex = -1;
        currentSpreadsheetCell = null;

        spreadsheetContainer.innerHTML = '';

        if (spreadsheetData.length === 0) {
            const emptyState = document.createElement('div');
            emptyState.className = 'spreadsheet-empty-state';
            emptyState.textContent = 'This plist is empty. Use the Add Row button or context menu to create entries.';
            spreadsheetContainer.appendChild(emptyState);
            selectedRowElement = null;
            selectedRowIndex = -1;
            selectedPath = null;
            applySearchHighlights();
            return;
        }

        const table = createSpreadsheetTable(spreadsheetData);
        spreadsheetContainer.appendChild(table);
        setupSpreadsheetEventListeners(table);

        let targetIndex = -1;
        if (previousPath) {
            targetIndex = spreadsheetData.findIndex(entry => pathsEqual(entry.path, previousPath));
        }

        if (targetIndex >= 0) {
            selectSpreadsheetRowByIndex(targetIndex);
            const targetCell = table.querySelector(`[data-row="${targetIndex}"][data-column="${previousColumn}"]`) ||
                table.querySelector(`[data-row="${targetIndex}"][data-column="0"]`);
            if (targetCell) {
                targetCell.focus();
            }
        } else {
            const firstCell = table.querySelector('.spreadsheet-cell');
            if (firstCell) {
                firstCell.focus();
            }
        }

        // Re-apply search highlights after render
        applySearchHighlights();
    }

    // =============================================================================
    // CONTEXT MENU
    // =============================================================================

    function initializeContextMenu() {
        contextMenu = document.createElement('div');
        contextMenu.className = 'context-menu';
        contextMenu.style.cssText = 'position: absolute; background: var(--vscode-menu-background); border: 1px solid var(--vscode-menu-border); border-radius: 3px; padding: 4px 0; z-index: 1000; display: none; min-width: 150px; box-shadow: 0 2px 8px rgba(0,0,0,0.1);';
        
        document.body.appendChild(contextMenu);
        
        // Hide context menu when clicking elsewhere
        document.addEventListener('click', () => {
            if (contextMenu) {
                contextMenu.style.display = 'none';
            }
        });
    }

    function showContextMenu(event, entry) {
        if (!contextMenu || !entry) return;

        contextMenu.innerHTML = '';

        const parentPath = entry.path.slice(0, -1);
        const parentItem = findItemByPath(parentPath);
        const parentType = parentItem?.value?.type === 'array' ? 'array' : 'dict';
        const latestEntry = findItemByPath(entry.path);
        const effectiveValue = latestEntry?.value ?? entry.value;
        const isContainer = effectiveValue && (effectiveValue.type === 'dict' || effectiveValue.type === 'array');
        entry.isContainer = Boolean(isContainer);
        if (effectiveValue) {
            entry.value = effectiveValue;
        }

        contextMenu.appendChild(createMenuItem('Add Sibling', () => handleAddSibling(entry, parentType)));

        if (isContainer) {
            const childLabel = effectiveValue.type === 'array' ? 'Add Array Item' : 'Add Child';
            contextMenu.appendChild(createMenuItem(childLabel, () => handleAddChild(entry)));

            const toggleLabel = isEntryCollapsed(entry) ? 'Expand' : 'Collapse';
            contextMenu.appendChild(createMenuItem(toggleLabel, () => toggleContainerEntry(entry)));
        }

        if (entry.path.length > 0) {
            contextMenu.appendChild(createMenuItem('Delete', () => handleDelete(entry)));
        }

        contextMenu.style.left = `${event.pageX}px`;
        contextMenu.style.top = `${event.pageY}px`;
        contextMenu.style.display = 'block';

        event.preventDefault();
        event.stopPropagation();
    }

    function createMenuItem(text, onclick) {
        const item = document.createElement('div');
        item.className = 'context-menu-item';
        item.textContent = text;
        item.style.cssText = 'padding: 6px 12px; cursor: pointer; color: var(--vscode-menu-foreground); font-size: 13px;';
        
        item.addEventListener('mouseenter', () => {
            item.style.backgroundColor = 'var(--vscode-menu-selectionBackground)';
            item.style.color = 'var(--vscode-menu-selectionForeground)';
        });
        
        item.addEventListener('mouseleave', () => {
            item.style.backgroundColor = '';
            item.style.color = 'var(--vscode-menu-foreground)';
        });
        
        item.addEventListener('click', () => {
            contextMenu.style.display = 'none';
            onclick();
        });
        
        return item;
    }

    // =============================================================================
    // DATA OPERATIONS
    // =============================================================================

    async function handleAddRow(parentEntry) {
        const parentPath = parentEntry ? parentEntry.path : [];
        const parentType = parentEntry && parentEntry.value?.type === 'array' ? 'array' : 'dict';
        await performAdd(parentPath, parentType);
    }

    async function handleAddChild(entry) {
        if (!entry) return;
        const latestEntry = findItemByPath(entry.path);
        const type = latestEntry?.value?.type ?? entry.value?.type;
        if (type !== 'dict' && type !== 'array') {
            return;
        }
        await performAdd(entry.path, type);
    }

    async function handleAddSibling(entry, parentTypeOverride) {
        if (!entry) return;
        const parentPath = entry.path.slice(0, -1);
        let parentType = parentTypeOverride;
        if (!parentType) {
            const parentItem = findItemByPath(parentPath);
            parentType = parentItem?.value?.type === 'array' ? 'array' : 'dict';
        }
        await performAdd(parentPath, parentType);
    }

    async function handleDelete(entry) {
        const confirmed = await requestConfirm({
            message: `Delete "${entry.key || (entry.isArrayItem ? `[${entry.arrayIndex}]` : 'item')}"?`,
            confirmLabel: 'Delete'
        });
        
        if (!confirmed) return;
        
        vscode.postMessage({
            type: 'delete',
            data: {
                path: entry.path
            }
        });
    }

    function addNewRow() {
        const selectedEntry = getSelectedItem();
        if (selectedEntry) {
            void handleAddSibling(selectedEntry);
        } else {
            void handleAddRow(null);
        }
    }

    function refreshData() {
        vscode.postMessage({ type: 'refresh' });
    }

    function getSelectedItem() {
        if (selectedRowIndex < 0 || selectedRowIndex >= spreadsheetData.length) {
            return null;
        }
        return spreadsheetData[selectedRowIndex];
    }

    async function performAdd(parentPath, parentType) {
        const isArrayParent = parentType === 'array';
        const normalizedPath = Array.isArray(parentPath) ? [...parentPath] : [];
        let keyValue = '';

        if (!isArrayParent) {
            const key = await requestInput({
                prompt: 'Enter key name:',
                value: 'newKey'
            });
            if (!key) {
                return;
            }
            keyValue = key;
        }

        vscode.postMessage({
            type: 'add',
            data: {
                parentPath: normalizedPath,
                key: keyValue,
                value: '',
                type: 'string'
            }
        });
    }

    function findItemByPath(path) {
        if (!Array.isArray(path) || path.length === 0) {
            return null;
        }

        let currentItems = plistTree;
        let currentItem = null;

        for (let i = 0; i < path.length; i++) {
            const segment = path[i];
            currentItem = currentItems.find(candidate => {
                const candidatePath = Array.isArray(candidate.path) ? candidate.path : [];
                const lastSegment = candidatePath[candidatePath.length - 1];
                return lastSegment === segment;
            });

            if (!currentItem) {
                return null;
            }

            currentItems = currentItem.children || [];
        }

        return currentItem;
    }

    // =============================================================================
    // UTILITY FUNCTIONS
    // =============================================================================

    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    function getPathKey(path) {
        return JSON.stringify(path ?? []);
    }

    function pathsEqual(a, b) {
        if (!Array.isArray(a) || !Array.isArray(b)) {
            return false;
        }
        if (a.length !== b.length) {
            return false;
        }
        return a.every((segment, index) => segment === b[index]);
    }

    function showError(message) {
        if (errorMessage) {
            errorMessage.textContent = message;
            errorMessage.style.display = 'block';
        }
    }

    function hideError() {
        if (errorMessage) {
            errorMessage.style.display = 'none';
        }
    }

    // =============================================================================
    // REQUEST SYSTEM (for user input)
    // =============================================================================

    async function requestInput(options) {
        const requestId = nextRequestId();
        return new Promise(resolve => {
            requestResolvers.set(requestId, value => {
                resolve(typeof value === 'string' ? value : null);
            });
            vscode.postMessage({
                type: 'requestInput',
                data: {
                    requestId,
                    prompt: options.prompt,
                    value: options.value ?? '',
                }
            });
        });
    }

    async function requestConfirm(options) {
        const requestId = nextRequestId();
        return new Promise(resolve => {
            requestResolvers.set(requestId, value => {
                resolve(Boolean(value));
            });
            vscode.postMessage({
                type: 'requestConfirm',
                data: {
                    requestId,
                    message: options.message,
                    confirmLabel: options.confirmLabel,
                }
            });
        });
    }

    function resolveRequest(payload) {
        if (!payload || typeof payload.requestId !== 'string') {
            return;
        }
        const resolver = requestResolvers.get(payload.requestId);
        if (!resolver) {
            return;
        }
        requestResolvers.delete(payload.requestId);
        resolver(payload.value ?? payload.confirmed);
    }

    function nextRequestId() {
        requestCounter += 1;
        return `req-${requestCounter}`;
    }

    document.addEventListener('keydown', (e) => {
        // Global search (Cmd/Ctrl + F)
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
            e.preventDefault();
            openSearchPanel();
            return;
        }

        if (e.ctrlKey || e.metaKey) {
            switch (e.key) {
                case 'n': {
                    e.preventDefault();
                    const selectedEntry = getSelectedItem();
                    if (selectedEntry) {
                        void handleAddSibling(selectedEntry);
                    } else {
                        void handleAddRow(null);
                    }
                    break;
                }
                case 'r':
                    e.preventDefault();
                    refreshData();
                    break;
                case 'Backspace':
                case 'Delete': {
                    const selectedEntry = getSelectedItem();
                    if (selectedEntry) {
                        e.preventDefault();
                        void handleDelete(selectedEntry);
                    }
                    break;
                }
            }
        }
    });

    // =====================================================================
    // SEARCH IMPLEMENTATION
    // =====================================================================

    /** Initialize floating search UI */
    function initializeSearchUI() {
        // Create elements dynamically to avoid HTML changes in provider
        searchPanel = document.createElement('div');
        searchPanel.className = 'plist-search-panel hidden';
        searchPanel.setAttribute('role', 'dialog');
        searchPanel.setAttribute('aria-label', 'Search in plist');
        searchPanel.innerHTML = `
            <div class="plist-search-row">
                <input type="text" class="plist-search-input" placeholder="Search (Enter to jump, Esc to close)" aria-label="Search" />
                <div class="plist-search-counter" aria-live="polite">0/0</div>
                <div class="plist-search-buttons">
                    <button class="plist-search-prev" title="Previous (Shift+Enter)">◂</button>
                    <button class="plist-search-next" title="Next (Enter)">▸</button>
                    <button class="plist-search-close" title="Close (Esc)">✕</button>
                </div>
            </div>`;
        document.body.appendChild(searchPanel);

        searchInput = searchPanel.querySelector('.plist-search-input');
        searchCloseBtn = searchPanel.querySelector('.plist-search-close');
        searchPrevBtn = searchPanel.querySelector('.plist-search-prev');
        searchNextBtn = searchPanel.querySelector('.plist-search-next');
        searchCountEl = searchPanel.querySelector('.plist-search-counter');

        searchInput.addEventListener('input', () => {
            searchQuery = searchInput.value;
            rebuildSearchMatches();
        });

        searchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                if (e.shiftKey) {
                    gotoPreviousMatch();
                } else {
                    gotoNextMatch();
                }
            } else if (e.key === 'Escape') {
                e.preventDefault();
                closeSearchPanel();
            }
        });

        searchCloseBtn.addEventListener('click', () => closeSearchPanel());
        searchPrevBtn.addEventListener('click', () => gotoPreviousMatch());
        searchNextBtn.addEventListener('click', () => gotoNextMatch());
    }

    /** Show search panel and focus input */
    function openSearchPanel() {
        if (!searchPanel) return;
        searchPanel.classList.remove('hidden');
        searchPanel.classList.add('visible');
        requestAnimationFrame(() => {
            searchInput?.focus();
            searchInput?.select();
        });
        if (searchQuery) {
            rebuildSearchMatches();
        }
    }

    /** Hide search panel and clear highlights */
    function closeSearchPanel() {
        if (!searchPanel) return;
        searchPanel.classList.add('hidden');
        searchPanel.classList.remove('visible');
        clearSearchHighlights();
    }

    /** Recompute matches for current query */
    function rebuildSearchMatches() {
        clearSearchHighlights();
        searchMatches = [];
        currentMatchIndex = -1;
        if (!searchQuery) {
            updateSearchCounter();
            return;
        }
        const q = searchQuery.toLowerCase();
        const rows = document.querySelectorAll('.spreadsheet-row');
        rows.forEach(row => {
            const rowIndex = parseInt(row.dataset.rowIndex || '-1');
            if (Number.isNaN(rowIndex)) return;
            const cells = row.querySelectorAll('.spreadsheet-cell');
            let rowMatches = [];
            cells.forEach((cell, colIdx) => {
                const contentEl = cell.querySelector('.cell-content');
                if (!contentEl) return;
                const text = contentEl.textContent || '';
                if (!text) return;
                const lower = text.toLowerCase();
                if (lower.includes(q)) {
                    // highlight occurrences in this cell
                    const highlightedHtml = highlightOccurrences(text, q);
                    contentEl.innerHTML = highlightedHtml;
                    rowMatches.push({ col: colIdx, cell });
                }
            });
            if (rowMatches.length > 0) {
                searchMatches.push({ rowIndex, matches: rowMatches });
            }
        });
        if (searchMatches.length > 0) {
            currentMatchIndex = 0;
            focusCurrentMatch();
        }
        updateSearchCounter();
    }

    /** Re-apply search highlighting after a re-render */
    function applySearchHighlights() {
        if (!searchQuery) return; // nothing to do
        // Re-run matches after re-render
        const existingQuery = searchQuery;
        const savedIndex = currentMatchIndex;
        rebuildSearchMatches();
        if (savedIndex >= 0 && savedIndex < searchMatches.length) {
            currentMatchIndex = savedIndex;
            focusCurrentMatch();
            updateSearchCounter();
        }
    }

    /** Remove all search highlight spans */
    function clearSearchHighlights() {
        // remove highlight spans
        document.querySelectorAll('.plist-search-hit').forEach(span => {
            const parent = span.parentNode;
            if (!parent) return;
            parent.replaceChild(document.createTextNode(span.textContent || ''), span);
            parent.normalize();
        });
        document.querySelectorAll('.plist-search-current').forEach(el => el.classList.remove('plist-search-current'));
    }

    /**
     * Wrap occurrences of needle inside text using span tags
     * @param {string} text
     * @param {string} lowerNeedle already lowercased
     * @returns {string}
     */
    function highlightOccurrences(text, lowerNeedle) {
        const lowerText = text.toLowerCase();
        let result = '';
        let i = 0;
        const len = lowerNeedle.length;
        while (i < text.length) {
            const idx = lowerText.indexOf(lowerNeedle, i);
            if (idx === -1) {
                result += escapeHtml(text.slice(i));
                break;
            }
            result += escapeHtml(text.slice(i, idx));
            const matchPortion = escapeHtml(text.slice(idx, idx + len));
            result += `<span class="plist-search-hit">${matchPortion}</span>`;
            i = idx + len;
        }
        return result;
    }

    /** Focus the current match by adding current class and scrolling */
    function focusCurrentMatch() {
        document.querySelectorAll('.plist-search-current').forEach(el => el.classList.remove('plist-search-current'));
        if (currentMatchIndex < 0 || currentMatchIndex >= searchMatches.length) return;
        const entry = searchMatches[currentMatchIndex];
        if (!entry || !Array.isArray(entry.matches) || entry.matches.length === 0) return;
        const firstCell = entry.matches[0].cell.querySelector('.plist-search-hit');
        if (firstCell) {
            firstCell.classList.add('plist-search-current');
            // Scroll into view
            firstCell.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }
    }

    /** Advance to next search match */
    function gotoNextMatch() {
        if (searchMatches.length === 0) return;
        currentMatchIndex = (currentMatchIndex + 1) % searchMatches.length;
        focusCurrentMatch();
        updateSearchCounter();
    }

    /** Go to previous search match */
    function gotoPreviousMatch() {
        if (searchMatches.length === 0) return;
        currentMatchIndex = (currentMatchIndex - 1 + searchMatches.length) % searchMatches.length;
        focusCurrentMatch();
        updateSearchCounter();
    }

    /** Update fraction indicator (current/total) */
    function updateSearchCounter() {
        if (!searchCountEl) return;
        if (!searchQuery) {
            searchCountEl.textContent = '0/0';
            return;
        }
        const total = searchMatches.length;
        const current = total === 0 ? 0 : (currentMatchIndex + 1);
        searchCountEl.textContent = `${current}/${total}`;
    }

})();
