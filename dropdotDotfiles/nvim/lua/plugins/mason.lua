return {
  "mason-org/mason.nvim",
  event = { "BufReadPost", "BufNewFile" }, -- needs to boot up for LSPs and linters
  cmd = "Mason",
  opts = {},
}
