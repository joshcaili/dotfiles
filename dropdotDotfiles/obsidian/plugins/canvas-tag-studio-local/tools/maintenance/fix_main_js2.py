import re
import sys

def process(path):
    with open(path, 'r') as f:
        content = f.read()

    # remaining is_category, is_entity
    content = re.sub(r'is_category:\s*false,\n?', '', content)
    content = re.sub(r'if \(tag\.is_category\) \{\n\s*//[^}]*\}\n', '', content)
    content = re.sub(r'if \(tag\.is_category\) \{', 'if (false) {', content)
    
    # UI toggleOptions block
    ui_block = r'''const toggleOptions = \[tagDef\.is_category \? "Unset as Category" : "Set as Category"\];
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
    content = re.sub(ui_block, '', content)

    # and another form of the toggle block
    ui_block_2 = r'''const toggleOptions = \[tagDef\.is_category \? "Unset as Category" : "Set as Category"\];.*?\}\);.*?\}\);.*?\}\);'''
    content = re.sub(ui_block_2, '', content, flags=re.DOTALL)

    # the broken line: node_file: entry.        display_name: entry.display_name,
    content = content.replace("node_file: entry.        display_name: entry.display_name,", "display_name: entry.display_name,")
    
    content = re.sub(r'if \(entry\.node_file === oldPath\) \{.*?\} else if \(entry\.node_file && entry\.node_file\.startsWith\(oldPrefix\)\) \{.*?\}\s*', '', content, flags=re.DOTALL)

    with open(path, 'w') as f:
        f.write(content)

process('/Users/jesh/Downloads/ObsidianTagStudioPlugin/ObsidianTagsTest/.obsidian/plugins/canvas-filter/src/main.js')
