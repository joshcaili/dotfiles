local parsers = {
  "c",
  "cpp",
  "css",
  "html",
  "javascript",
  "json",
  "lua",
  "markdown",
  "markdown_inline",
  "python",
  "query",
  "typescript",
  "vim",
  "vimdoc",
}

local filetypes = {
  "c",
  "cpp",
  "css",
  "html",
  "javascript",
  "json",
  "lua",
  "markdown",
  "python",
  "query",
  "typescript",
  "vim",
  "vimdoc",
}

return {
  "neovim-treesitter/nvim-treesitter",
  branch = "main",
  lazy = false,
  build = ":TSUpdate",
  dependencies = {
    "neovim-treesitter/treesitter-parser-registry",
  },
  config = function()
    local treesitter = require("nvim-treesitter")

    treesitter.setup()
    treesitter.install(parsers)

    vim.api.nvim_create_autocmd("FileType", {
      group = vim.api.nvim_create_augroup("user_treesitter", { clear = true }),
      pattern = filetypes,
      callback = function()
        vim.treesitter.start()
      end,
    })
  end,
}
