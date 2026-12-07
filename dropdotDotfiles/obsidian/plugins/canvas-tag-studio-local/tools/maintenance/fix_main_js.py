import re
import sys

def process(path):
    with open(path, 'r') as f:
        content = f.read()

    # Remove node_file assignments
    # const node_file = String(cn.node_file || "") || (canvas_path === TAGSTUDIO_VAULT_FILE_SENTINEL ? node_id : "");
    # const node_file = String(entry.node_file || "") || (canvas_path === TAGSTUDIO_VAULT_FILE_SENTINEL ? node_id : "");
    content = re.sub(r'const node_file = String\(.*\.node_file \|\| ""\) \|\| \(canvas_path === TAGSTUDIO_VAULT_FILE_SENTINEL \? node_id : ""\);\n', '', content)
    
    # In object literals
    content = re.sub(r'node_file,\n', '', content)
    content = re.sub(r'node_file:\s*canvas_path === TAGSTUDIO_VAULT_FILE_SENTINEL \? node_id : "",\n', '', content)
    content = re.sub(r'node_file:\s*node\.file \|\| "",\n', '', content)
    content = re.sub(r'node_file:\s*normalized,\n', '', content)
    content = re.sub(r'node_file:\s*entry\.node_file,\n', '', content)

    # In assignments
    content = re.sub(r'existing\.node_file = node\.file \|\| "";\n', '', content)
    content = re.sub(r'existing\.node_file = normalized;\n', '', content)
    content = re.sub(r'entry\.node_file = newPath;\n', '', content)
    content = re.sub(r'entry\.node_file = entry\.node_id;\n', '', content)

    # if (entry.node_file === oldPath) ...
    node_file_if_block = r'''if \(entry\.node_file === oldPath\) \{
\s*entry\.node_file = newPath;
\s*\} else if \(entry\.node_file && entry\.node_file\.startsWith\(oldPrefix\)\) \{
\s*entry\.node_file = newPrefix \+ entry\.node_file\.slice\(oldPrefix\.length\);
\s*\}'''
    content = re.sub(node_file_if_block, '', content)
    
    # In ternary or derived assignments
    content = re.sub(r'entry\.node_file \|\| entry\.node_id', 'entry.node_id', content)
    
    # filename = (canvasNode.node_file || "").split("/").pop();
    content = content.replace('filename = (canvasNode.node_file || "").split("/").pop();', 'filename = (canvasNode.node_id || "").split("/").pop();')

    # const itemPath = canvasNode.canvas_path === TAGSTUDIO_VAULT_FILE_SENTINEL ? canvasNode.node_id : (canvasNode.node_file || "");
    content = content.replace('canvasNode.node_file || ""', 'canvasNode.node_id || ""')

    # const filename = (canvasNode.display_name || canvasNode.node_file || "").split("/").pop().toLowerCase();
    content = content.replace('canvasNode.display_name || canvasNode.node_file || ""', 'canvasNode.display_name || canvasNode.node_id || ""')
    
    # const nodeFile = canvasNode.node_file || "";
    content = content.replace('const nodeFile = canvasNode.node_file || "";', 'const nodeFile = canvasNode.node_id || "";')
    
    content = content.replace('hit.node_file', 'hit.node_id')

    # Now handle is_category and is_entity
    content = re.sub(r'if \(tag\.is_entity\) parts\.push\("\[Entity\]"\);\s*', '', content)
    content = re.sub(r'if \(tag\.is_category\) parts\.push\("\[Category\]"\);\s*', '', content)
    content = re.sub(r'if \(tagSelf && tagSelf\.is_category\) \{\s*', 'if (false) {', content)
    content = re.sub(r'if \(node\.tag && node\.tag\.is_category\) labelParts\.push\("\[Category\]"\);\s*', '', content)
    
    # Remove is_category property from object literals
    content = re.sub(r'is_category:\s*false,\n', '', content)
    content = re.sub(r'is_category:\s*!!tag\.is_category,\n', '', content)
    content = re.sub(r'isCategory:\s*!!tag\.is_category,\n', '', content)

    # Boolean checking
    content = re.sub(r'if \(typeof tag\.is_category !== "boolean"\) \{\s*tag\.is_category = false;\s*\}\s*', '', content)

    # property checking and assigning
    content = re.sub(r'if \(Object\.prototype\.hasOwnProperty\.call\(options, "is_category"\)\) \{\s*tag\.is_category = !!options\.is_category;\s*\}\s*', '', content)

    # Remove category UI element
    cat_ui_block = r'''const toggleOptions = \[tagDef\.is_category \? "Unset as Category" : "Set as Category"\];
\s*toggleOptions\.forEach\(\(opt, i\) => \{
\s*menu\.addItem\(\(item\) => \{
\s*item\.setTitle\(opt\)
\s*\.setIcon\(i === 0 \? "tag" : "tag"\)
\s*\.onClick\(\(\) => \{
\s*const newIsCategory = !tagDef\.is_category;
\s*const updated = this\.updateTagDefinitionById\(tagDef\.id, \{ is_category: newIsCategory \}\);
\s*if \(updated\) \{
\s*new Notice\(newIsCategory \? "Tag set as category\." : "Tag unset as category\."\);
\s*\} else \{
\s*new Notice\("Failed to update tag\."\);
\s*\}
\s*\}\);
\s*\}\);
\s*\}\);'''
    content = re.sub(cat_ui_block, '', content)

    with open(path, 'w') as f:
        f.write(content)

process('/Users/jesh/Downloads/ObsidianTagStudioPlugin/ObsidianTagsTest/.obsidian/plugins/canvas-filter/src/main.js')
