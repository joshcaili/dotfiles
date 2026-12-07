return {
  "mason-org/mason-lspconfig.nvim",
  event = { "BufReadPost", "BufNewFile" },
  dependencies = {
    { "mason-org/mason.nvim", opts = {} },
    "neovim/nvim-lspconfig",
  },
  opts = {
    ensure_installed = {
      "clangd",
      "pyright",
      "marksman",
      "lua_ls",
      "eslint",
      "ts_ls",
      "ruff",
      "yamlls",
      "jsonls",
      "neocmake",
      "stylua",
      "vtsls",
      "intelephense",
    },
    automatic_enable = true,
  },
}
