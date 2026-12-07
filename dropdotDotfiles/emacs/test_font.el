(message "Default font for U+2610: %S" (font-info (internal-char-font nil ?☐)))
(set-fontset-font t '(#x2600 . #x26FF) "Apple Symbols")
(message "After Apple Symbols font for U+2610: %S" (font-info (internal-char-font nil ?☐)))
