-- Jumper DB paths with spaces: store as Mobile\ Documents (argv verbatim), not quotes.
-- Neovim: BufRead/BufWrite/DirChanged → plugin/jumper.lua (patched by init after :Lazy sync).
-- DirChanged uses vim.fn.getcwd(0,0) (not uv.cwd) so :tcd from Oil ~ matches Vim cwd and gets \-escaped rows.
-- zsh: source extra/jumper-quoted-zsh.zsh after jumper shell so precmd matches.
-- Dedupe: remove plain or legacy "quoted" rows when a backslash-escaped row exists for the same path.

local function patch_jumper_plugin_jumper2()
    local p = vim.fs.joinpath(vim.fn.stdpath("data"), "lazy", "jumper.nvim", "plugin", "jumper.lua")
    local fh = io.open(p, "r")
    if not fh then
        return
    end
    local s = fh:read("*a")
    fh:close()

    local changed = false
    if not (s:find("jumper2_db_shell_escape", 1, true) or s:find("path = (path:gsub", 1, true)) then
        local repl = "    path = vim.fs.normalize(path)\n"
            .. "    -- jumper2_db_shell_escape: jumper stores argv verbatim; use \\ before each space.\n"
            .. "    path = (path:gsub(\" \", \"\\\\ \"))\n\n"
            .. "    -- exclude git files"
        local quoted = "    path = vim.fs.normalize(path)\n"
            .. "    -- Store paths with literal ASCII quotes in the DB (jumper writes argv verbatim).\n"
            .. "    path = '\"' .. path .. '\"'\n\n"
            .. "    -- exclude git files"
        local plain = "    path = vim.fs.normalize(path)\n\n    -- exclude git files"
        if s:find(quoted, 1, true) then
            s = s:gsub(quoted, repl, 1)
            changed = true
        elseif s:find(plain, 1, true) then
            s = s:gsub(plain, repl, 1)
            changed = true
        end
    end

    do
        local s2, n = s:gsub(
            "update_database(uv.cwd(), 1.0, \"directories\")",
            [[update_database(vim.fn.getcwd(0, 0), 1.0, "directories")]],
            1
        )
        if n > 0 then
            s = s2
            changed = true
        end
    end
    do
        local s2, n = s:gsub(
            "local uv = vim.uv or vim.loop\nlocal j = require%('jumper'%)",
            "local j = require('jumper')",
            1
        )
        if n > 0 then
            s = s2
            changed = true
        end
    end

    if changed then
        fh = io.open(p, "w")
        if fh then
            fh:write(s)
            fh:close()
        end
    end
end

return {
    "homerours/jumper.nvim",
    dependencies = { "ibhagwan/fzf-lua" },
    enabled = true,
    init = patch_jumper_plugin_jumper2,
    config = function()
        local jumper = require("jumper.fzf-lua")

        local function unescape_shell_spaces(path)
            if #path >= 2 and path:sub(1, 1) == '"' and path:sub(-1) == '"' then
                path = path:sub(2, -2)
            end
            return (path:gsub("\\ ", " "))
        end

        --- For zsh/bash `cd` etc.: backslash only before spaces (not full shellescape).
        local function shell_escape_spaces(path)
            return (path:gsub(" ", "\\ "))
        end

        local function yank_shell_escaped_path(selected)
            local f = require("fzf-lua").path.entry_to_file(selected[1])
            local esc = shell_escape_spaces(unescape_shell_spaces(f.path))
            vim.fn.setreg("+", esc)
            vim.fn.setreg('"', esc)
        end

        -- Override jump_to_directory to open directories with oil instead of netrw
        jumper.jump_to_directory = function(opts)
            opts = opts or {}
            opts.exec_empty_query = true
            opts.actions = {
                default = function(selected)
                    local f = require("fzf-lua").path.entry_to_file(selected[1])
                    local p = unescape_shell_spaces(f.path)
                    if vim.fn.isdirectory(p) == 1 then
                        _G.oil_ui.open_oil_in_preferred_mode(p)
                    else
                        vim.cmd("edit " .. vim.fn.fnameescape(p))
                    end
                end,
                ["alt-s"] = yank_shell_escaped_path,
            }
            opts.fzf_opts = { ['--keep-right'] = true, ['--ansi'] = true }
            opts = require("fzf-lua").config.normalize_opts(opts, "files")
            opts.preview = {
                type = 'cmd',
                fn = function(items)
                    local f = require("fzf-lua").path.entry_to_file(items[1])
                    return "ls -1UpC --color=always "
                        .. vim.fn.shellescape(vim.fs.normalize(unescape_shell_spaces(f.path)))
                end
            }
            opts.cwd_prompt = false
            opts.previewer = true
            require("fzf-lua").fzf_live(function(q)
                local cmd = require("jumper").make_command("directories", opts, q[1])
                return vim.fn.systemlist(cmd)
            end, opts)
        end

        local function jump_to_oil_3pane()
          local jumper_mod = require("jumper")
          local fzf = require("fzf-lua")

          local opts = {
            exec_empty_query = true,
            actions = {
              ["default"] = function(selected)
                local f = fzf.path.entry_to_file(selected[1])
                _G.oil_ui.open_oil_in_preferred_mode(unescape_shell_spaces(f.path))
              end,
              ["alt-s"] = yank_shell_escaped_path,
            },
            fzf_opts = { ['--keep-right'] = true, ['--ansi'] = true },
            preview = {
              type = 'cmd',
              fn = function(items)
                local f = fzf.path.entry_to_file(items[1])
                return "ls -1UpC --color=always "
                    .. vim.fn.shellescape(vim.fs.normalize(unescape_shell_spaces(f.path)))
              end
            },
            cwd_prompt = false,
            previewer = true,
          }
          opts = fzf.config.normalize_opts(opts, "files")

          fzf.fzf_live(function(q)
            local cmd = jumper_mod.make_command("directories", opts, q[1])
            return vim.fn.systemlist(cmd)
          end, opts)
        end

        vim.keymap.set('n', '<leader>ffd', jump_to_oil_3pane)

        vim.keymap.set("n", "<leader>fff", function()
            jumper.jump_to_file({
                actions = {
                    default = function(selected)
                        local f = require("fzf-lua").path.entry_to_file(selected[1])
                        vim.cmd("edit " .. vim.fn.fnameescape(unescape_shell_spaces(f.path)))
                    end,
                },
            })
        end)

        vim.keymap.set('n', '<leader>ffg', jumper.find_in_files)

        require("jumper").setup({
            jumper_max_results = 200,
            jumper_max_completion_results = 10,
            jumper_beta = 0.9,
            jumper_syntax = "fuzzy",
            jumper_home_tilde = true,
            jumper_relative = false,
            jumper_case_sensitivity = "insensitive",
        })

        -- :Z / :Zf from plugin/jumper.nvim use vim.cmd.cd / edit and break on spaces; redo here.
        do
            local j = require("jumper")
            local z_config = { jumper_max_results = 1, jumper_colors = false }

            local function make_completion_function(type)
                return function(prompt, _, _)
                    local cmd = j.make_command(type, {
                        jumper_max_results = j.config.jumper_max_completion_results,
                        jumper_colors = false,
                    }, prompt)
                    return vim.tbl_map(function(line)
                        return vim.fn.fnameescape(unescape_shell_spaces(line))
                    end, vim.fn.systemlist(cmd))
                end
            end

            local function z(opts)
                local query = opts.args and opts.args ~= "" and vim.fs.normalize(opts.args) or ""
                local cmd = j.make_command("directories", z_config, query)
                local dir = vim.fn.systemlist(cmd)
                if dir[1] then
                    vim.api.nvim_set_current_dir(unescape_shell_spaces(dir[1]))
                else
                    vim.print("No match found.")
                end
            end

            local function zf(opts)
                local query = opts.args and opts.args ~= "" and vim.fs.normalize(opts.args) or ""
                local cmd = j.make_command("files", z_config, query)
                local dir = vim.fn.systemlist(cmd)
                if dir[1] then
                    vim.cmd("edit " .. vim.fn.fnameescape(unescape_shell_spaces(dir[1])))
                else
                    vim.print("No match found.")
                end
            end

            pcall(vim.api.nvim_del_user_command, "Z")
            pcall(vim.api.nvim_del_user_command, "Zf")
            vim.api.nvim_create_user_command("Z", z, {
                nargs = "*",
                complete = make_completion_function("directories"),
            })
            vim.api.nvim_create_user_command("Zf", zf, {
                nargs = "*",
                complete = make_completion_function("files"),
            })
        end

        local function jfolders_db_path()
            local e = os.getenv("__JUMPER_FOLDERS")
            if e and e ~= "" then
                return vim.fs.normalize(e)
            end
            return vim.fs.normalize(vim.fs.joinpath(vim.fn.expand("~"), ".jfolders"))
        end

        local function jfiles_db_path()
            local e = os.getenv("__JUMPER_FILES")
            if e and e ~= "" then
                return vim.fs.normalize(e)
            end
            return vim.fs.normalize(vim.fs.joinpath(vim.fn.expand("~"), ".jfiles"))
        end

        local function first_path_field(line)
            local i = line:find("|", 1, true)
            if not i then
                return nil
            end
            return line:sub(1, i - 1)
        end

        local function path_field_has_shell_escaped_spaces(pf)
            return pf:find("\\ ", 1, true) ~= nil
        end

        local function canonical_key_from_path_field(path_field)
            return vim.fs.normalize(unescape_shell_spaces(path_field))
        end

        --- Drop plain or legacy "…" rows when a …\ …\ row exists for the same logical path.
        local function dedupe_jumper_db_plain_or_quoted_when_escaped_exists(db_path)
            local fh = io.open(db_path, "r")
            if not fh then
                return
            end
            local content = fh:read("*a")
            fh:close()

            local lines = vim.split(content, "\n", { plain = true })
            local has_escaped = {}
            for _, line in ipairs(lines) do
                if line ~= "" then
                    local pf = first_path_field(line)
                    if pf and path_field_has_shell_escaped_spaces(pf) then
                        has_escaped[canonical_key_from_path_field(pf)] = true
                    end
                end
            end

            local kept = {}
            local changed = false
            for _, line in ipairs(lines) do
                if line == "" then
                    kept[#kept + 1] = ""
                else
                    local pf = first_path_field(line)
                    local drop = false
                    if
                        pf
                        and not path_field_has_shell_escaped_spaces(pf)
                        and has_escaped[canonical_key_from_path_field(pf)]
                    then
                        drop = true
                        changed = true
                    end
                    if not drop then
                        kept[#kept + 1] = line
                    end
                end
            end

            if not changed then
                return
            end

            local new_content = table.concat(kept, "\n")
            if content:sub(-1) == "\n" and new_content ~= "" and new_content:sub(-1) ~= "\n" then
                new_content = new_content .. "\n"
            end
            fh = io.open(db_path, "w")
            if fh then
                fh:write(new_content)
                fh:close()
            end
        end

        local function run_jumper_db_dedupes()
            dedupe_jumper_db_plain_or_quoted_when_escaped_exists(jfolders_db_path())
            dedupe_jumper_db_plain_or_quoted_when_escaped_exists(jfiles_db_path())
        end

        local function setup_jumper_db_dedupe_watchers()
            local uv = vim.uv or vim.loop
            local home = vim.fs.normalize(vim.fn.expand("~"))
            local deb = uv.new_timer()
            local function schedule_dedupe()
                deb:stop()
                deb:start(120, 0, function()
                    vim.schedule(run_jumper_db_dedupes)
                end)
            end

            local h = uv.new_fs_event()
            local ok, err = pcall(function()
                h:start(home, {}, function(errmsg, fname, _)
                    if errmsg then
                        return
                    end
                    if not fname then
                        return
                    end
                    fname = tostring(fname)
                    if fname == ".jfolders" or fname == ".jfiles" or vim.fs.basename(fname) == ".jfolders" or vim.fs.basename(fname) == ".jfiles" then
                        schedule_dedupe()
                    end
                end)
            end)
            if not ok then
                vim.notify("jumper2: could not watch $HOME for DB dedupe: " .. tostring(err), vim.log.levels.WARN)
            end
        end

        run_jumper_db_dedupes()
        setup_jumper_db_dedupe_watchers()
        vim.api.nvim_create_autocmd({ "DirChanged", "FocusGained", "BufUnload", "VimLeavePre" }, {
            pattern = "*",
            callback = function()
                vim.schedule(run_jumper_db_dedupes)
            end,
        })
    end,
}
