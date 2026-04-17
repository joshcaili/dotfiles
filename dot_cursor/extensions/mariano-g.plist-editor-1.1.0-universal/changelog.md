# Change Log

## [1.0.0] - 2025-09-22

### Added
- Initial release of Plist Editor extension
- Dual interface mode: Tree view and Spreadsheet view
- Complete support for all plist data types (string, number, boolean, date, data, array, dict)
- Excel-like keyboard navigation in spreadsheet mode
- Direct cell editing with Enter key activation
- Real-time synchronization with VS Code document
- VS Code theme integration
- Refresh command for reloading plist files
- Custom editor for .plist files with priority handling

### Features
- **Tree View Mode**: Hierarchical editor with expand/collapse functionality
- **Spreadsheet View Mode**: Table interface with keyboard navigation
- **Keyboard Shortcuts**: Arrow keys, Tab, Enter for navigation and editing
- **Type Support**: Comprehensive support for all Apple plist data types
- **Visual Integration**: Native VS Code theming and UI consistency

### Technical
- Built with TypeScript and esbuild
- Uses xmldom for reliable plist parsing
- Custom webview implementation for dual-mode interface
- Comprehensive error handling and validation

## [1.0.2] - 2025-09-23

### Features
- **Search Feature**: Now you can search directly in the editor (Command/Ctrl F)
- **.entitlements filetype supported**: Added support for entitlements files

