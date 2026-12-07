import re
import sys

def process(path):
    with open(path, 'r') as f:
        content = f.read()

    # Tag properties
    content = re.sub(r'is_category BOOLEAN,\s*is_entity BOOLEAN,\s*', '', content)
    content = re.sub(r'is_category: row\.is_category,\s*is_entity: row\.is_entity,\s*', '', content)
    content = re.sub(r't\.is_category AS is_category,\s*t\.is_entity AS is_entity,\s*', '', content)
    content = re.sub(r'is_category:\s*bool\(tag\.is_category\),\s*is_entity:\s*bool\(tag\.is_entity\),\s*', '', content)
    content = re.sub(r'is_category:\s*bool\(row\.is_category\),\s*is_entity:\s*bool\(row\.is_entity\),\s*', '', content)
    content = re.sub(r't\.is_category\s*=\s*row\.is_category,\s*t\.is_entity\s*=\s*row\.is_entity,\s*', '', content)
    content = re.sub(r'bool\(row\.is_category\),\s*bool\(row\.is_entity\),\s*', '', content)
    content = re.sub(r'bool\(tag\.is_category\),\s*bool\(tag\.is_entity\),\s*', '', content)
    content = re.sub(r'is_category:\s*\$is_category,\s*is_entity:\s*\$is_entity,\s*', '', content)
    content = re.sub(r'is_category:\s*false,\s*is_entity:\s*false,\s*', '', content)
    content = re.sub(r't\.is_category\s*=\s*\$is_category,\s*t\.is_entity\s*=\s*\$is_entity,\s*', '', content)
    content = re.sub(r'"is_category",\s*"is_entity",\s*', '', content)
    content = re.sub(r'is_category:\s*false,\s*is_entity:\s*false\s*,?', '', content)

    # Entry properties
    content = re.sub(r'node_file STRING,\s*', '', content)
    content = re.sub(r'node_file:\s*row\.node_file,\s*', '', content)
    content = re.sub(r'e\.node_file AS node_file,\s*', '', content)
    content = re.sub(r'node_file:\s*str\(entry\.node_file\),\s*', '', content)
    content = re.sub(r'node_file:\s*str\(row\.node_file\),\s*', '', content)
    content = re.sub(r'e\.node_file\s*=\s*row\.node_file,\s*', '', content)
    content = re.sub(r'str\(row\.node_file\),\s*', '', content)
    content = re.sub(r'str\(entry\.node_file\),\s*', '', content)
    content = re.sub(r'node_file:\s*\$node_file,\s*', '', content)
    content = re.sub(r'e\.node_file\s*=\s*\$node_file,\s*', '', content)
    content = re.sub(r'"node_file",\s*', '', content)
    
    # Specific object creations or removals
    content = re.sub(r'const node_file = str\(cn\.node_file\) \|\| \(canvas_path === VAULT_FILE_SENTINEL \? node_id : ""\);\n\s*merged\.push\(putProperties\(\{ id, canvas_path, node_id, node_type: str\(cn\.node_type\), node_file, display_name: str\(cn\.display_name\) \}',
                     'merged.push(putProperties({ id, canvas_path, node_id, node_type: str(cn.node_type), display_name: str(cn.display_name) }', content)
                     
    content = re.sub(r'const node_file = str\(entry\.node_file\) \|\| \(canvas_path === VAULT_FILE_SENTINEL \? node_id : ""\);\n\s*merged\.push\(putProperties\(\{ id, canvas_path, node_id, node_type: str\(entry\.node_type\), node_file, display_name: str\(entry\.display_name \|\| entry\.filename\) \}',
                     'merged.push(putProperties({ id, canvas_path, node_id, node_type: str(entry.node_type), display_name: str(entry.display_name || entry.filename) }', content)
                     
    content = re.sub(r'node_type: str\(entry\.suffix\) === "folder" \? "folder" : str\(entry\.suffix\), node_file: canvas_path === VAULT_FILE_SENTINEL \? node_id : "", display_name',
                     'node_type: str(entry.suffix) === "folder" ? "folder" : str(entry.suffix), display_name', content)
    
    # Remove assignments for next.node_file
    content = re.sub(r'next\.node_file = newValue;\s*', '', content)
    content = re.sub(r'next\.node_file = next\.node_id;\s*', '', content)
    content = re.sub(r'if \(next\.node_file === oldValue\) \{ next\.node_file = newValue; changed = true; \}\n\s*else if \(str\(next\.node_file\)\.startsWith\(oldPrefix\)\) \{ next\.node_file = newPrefix \+ str\(next\.node_file\)\.slice\(oldPrefix\.length\); changed = true; \}\n', '', content)
    content = re.sub(r'node_file:\s*str\(next\.node_file\),\s*', '', content)

    # other usages
    content = re.sub(r'if \(Object\.prototype\.hasOwnProperty\.call\(opts, "is_category"\)\) next\.is_category = !!opts\.is_category;\n', '', content)
    content = re.sub(r'if \(Object\.prototype\.hasOwnProperty\.call\(opts, "is_entity"\)\) next\.is_entity = !!opts\.is_entity;\n', '', content)

    with open(path, 'w') as f:
        f.write(content)

process('/Users/jesh/Downloads/ObsidianTagStudioPlugin/ObsidianTagsTest/.obsidian/plugins/canvas-filter/tagstudio-ladybugdb.js')
