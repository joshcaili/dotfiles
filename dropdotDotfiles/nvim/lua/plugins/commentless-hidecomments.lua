return {
enabled = false,
    "soemre/commentless.nvim",
    cmd = "Commentless",
    keys = {
        {
            "<leader>/",
            function()
                require("commentless").toggle()
            end,
            desc = "Toggle Comments",
        },
    },
    dependencies = {
        "neovim-treesitter/nvim-treesitter",
    },
    opts = {
        -- Customize Configuration
    },
}
