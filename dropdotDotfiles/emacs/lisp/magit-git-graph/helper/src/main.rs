//! Pure stdin -> layout -> stdout. No repository access or Git subprocesses.
use gleisbau::backend::git2::{assign_children, assign_sources_targets, correct_fork_merges};
use gleisbau::graph::{BranchInfo, CommitInfo, Oid, TrackMap};
use gleisbau::layout::layout_track_range;
use gleisbau::print::{format::CommitFormat, unicode::print_graph_terminal};
use gleisbau::settings::{
    BranchOrder, BranchSettings, BranchSettingsDef, Characters, MergePatterns, Settings,
};
use gleisbau::track::{branch_order, create_merge_branches, Binx};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    io::{self, Read},
    str::FromStr,
};

#[derive(Deserialize)]
struct Request {
    version: u32,
    commits: Vec<InputCommit>,
    #[serde(default)]
    refs: Vec<InputRef>,
    #[serde(default = "default_model")]
    model: String,
    model_toml: Option<String>,
    #[serde(default = "default_style")]
    style: String,
}
fn default_model() -> String {
    "git-flow".into()
}
fn default_style() -> String {
    "normal".into()
}

#[derive(Deserialize)]
struct InputCommit {
    id: String,
    parents: Vec<String>,
    summary: String,
}
#[derive(Deserialize)]
struct InputRef {
    id: String,
    name: String,
    kind: String,
}
#[derive(Serialize, Debug, PartialEq)]
struct Cell {
    text: String,
    color: Option<u8>,
}
#[derive(Serialize)]
struct Row {
    id: String,
    lines: Vec<Vec<Cell>>,
}
#[derive(Serialize)]
struct Response {
    version: u32,
    status: &'static str,
    rows: Vec<Row>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

fn settings(req: &Request) -> Result<Settings, String> {
    let def = if let Some(source) = &req.model_toml {
        toml::from_str::<BranchSettingsDef>(source).map_err(|e| e.to_string())?
    } else {
        match req.model.as_str() {
            "git-flow" => BranchSettingsDef::git_flow(),
            "simple" => BranchSettingsDef::simple(),
            "none" => BranchSettingsDef::none(),
            _ => return Err("Unknown branching model".into()),
        }
    };
    // Empty color lists panic inside upstream's modulo operation.
    let colors = serde_json::to_value(&def).map_err(|e| e.to_string())?;
    for key in ["terminal_colors", "svg_colors"] {
        if colors[key]["unknown"]
            .as_array()
            .is_none_or(|v| v.is_empty())
            || colors[key]["matches"].as_array().is_none_or(|v| {
                v.iter()
                    .any(|m| m[1].as_array().is_none_or(|v| v.is_empty()))
            })
        {
            return Err("Branch model requires nonempty color lists".into());
        }
    }
    if def.persistence.len() > 250 {
        return Err("Too many persistence groups".into());
    }
    Ok(Settings {
        reverse_commit_order: false,
        debug: false,
        colored: true,
        compact: true,
        include_remote: true,
        format: CommitFormat::from_str("oneline")?,
        wrapping: None,
        characters: Characters::from_str(&req.style)?,
        branch_order: BranchOrder::ShortestFirst(true),
        branches: BranchSettings::from(def).map_err(|e| e.to_string())?,
        merge_patterns: MergePatterns::default(),
    })
}

fn oid(s: &str) -> Result<Oid, String> {
    if s.len() != 40 {
        return Err("This gleisbau version requires SHA-1 object IDs".into());
    }
    Oid::from_str(s).map_err(|e| e.to_string())
}

// Adapted from gleisbau 0.7.5 backend/git2.rs, MIT, copyright Martin Lange.
// Same first-parent track assignment, but read ONLY supplied CommitInfo.
// See ../LICENSE.gleisbau. No Repository is created, even temporarily.
fn trace(tracks: &mut TrackMap, branch_idx: Binx) -> bool {
    let mut current = tracks.all_branches[branch_idx].target;
    let mut previous: Option<usize> = None;
    let mut start: Option<i32> = None;
    let mut assigned = false;
    while let Some(&index) = tracks.indices.get(&current) {
        if let Some(old) = tracks.commits[index].branch_trace {
            let old_start = tracks.all_branches[old].range.0.unwrap_or(0);
            let new_start = tracks.all_branches[branch_idx].range.0.unwrap_or(0);
            if tracks.all_branches[old].name == tracks.all_branches[branch_idx].name
                && old_start >= new_start
            {
                let branch = &mut tracks.all_branches[old];
                branch.range.0 = Some(index);
                if branch.range.1.is_some_and(|end| index > end) {
                    branch.range = (None, None);
                }
            } else {
                start = Some(match previous {
                    None => index as i32 - 1,
                    Some(prev) if tracks.commits[prev].is_merge() => tracks.commits[index]
                        .children
                        .iter()
                        .filter_map(|id| tracks.indices.get(id))
                        .copied()
                        .fold(prev, usize::max)
                        as i32,
                    _ => index as i32 - 1,
                });
                break;
            }
        }
        tracks.commits[index].branch_trace = Some(branch_idx);
        assigned = true;
        let Some(parent) = tracks.commits[index].parents.first() else {
            start = Some(index as i32);
            break;
        };
        previous = Some(index);
        current = *parent;
    }
    let branch = &mut tracks.all_branches[branch_idx];
    branch.range = match (branch.range.0, start) {
        (Some(end), Some(s)) if s < end as i32 => (None, None),
        (end, s) => (end, s.map(|v| v as usize)),
    };
    assigned
}

fn tracks(req: &Request, settings: &Settings) -> Result<TrackMap, String> {
    let mut tracks = TrackMap {
        commits: vec![],
        indices: HashMap::new(),
        all_branches: vec![],
    };
    for (i, input) in req.commits.iter().enumerate() {
        let id = oid(&input.id)?;
        if tracks.indices.insert(id, i).is_some() {
            return Err("Duplicate commit ID".into());
        }
        tracks.commits.push(CommitInfo {
            oid: id,
            parents: input
                .parents
                .iter()
                .map(|p| oid(p))
                .collect::<Result<_, _>>()?,
            children: vec![],
            branch_trace: None,
        });
    }
    for (i, commit) in tracks.commits.iter().enumerate() {
        if commit
            .parents
            .iter()
            .any(|p| tracks.indices.get(p).is_some_and(|&j| j <= i))
        {
            return Err("Commit order is not child-before-parent".into());
        }
    }
    assign_children(&mut tracks.commits, &tracks.indices);
    // Match CLI candidate precedence and stable ref order. Refs outside this
    // displayed subgraph are ignored; they cannot add or remove any commits.
    let mut tag_branches = vec![];
    for r in &req.refs {
        let target = oid(&r.id)?;
        let Some(&index) = tracks.indices.get(&target) else {
            continue;
        };
        let tag = r.kind == "tag";
        let b = BranchInfo {
            target,
            merge_target: None,
            source_branch: None,
            target_branch: None,
            name: r.name.clone(),
            persistence: if tag {
                settings.branches.persistence.len() as u8 + 1
            } else {
                branch_order(&r.name, &settings.branches.persistence) as u8
            },
            is_remote: r.kind == "remote",
            is_merged: false,
            is_tag: tag,
            range: if tag {
                (Some(index), None)
            } else {
                (None, Some(index))
            },
        };
        if tag {
            tag_branches.push(b);
        } else {
            tracks.all_branches.push(b);
        }
    }
    for (i, c) in tracks.commits.iter().enumerate() {
        tracks.all_branches.extend(create_merge_branches(
            &settings.merge_patterns,
            &settings.branches.persistence,
            &c.oid,
            &req.commits[i].summary,
            &c.parents,
            i + 1,
        ));
    }
    tracks.all_branches.extend(tag_branches);
    tracks
        .all_branches
        .sort_by_key(|b| (b.persistence, !b.is_merged));
    let mut keep = HashSet::new();
    for i in 0..tracks.all_branches.len() {
        if trace(&mut tracks, Binx::new(i)) {
            keep.insert(i);
        }
    }
    // Detached/range-only tips must remain selectable even without any ref.
    for i in 0..tracks.commits.len() {
        if tracks.commits[i].branch_trace.is_none() {
            let idx = tracks.all_branches.len();
            tracks.all_branches.push(BranchInfo {
                target: tracks.commits[i].oid,
                merge_target: None,
                source_branch: None,
                target_branch: None,
                name: format!("anonymous/{i}"),
                persistence: 254,
                is_remote: false,
                is_merged: false,
                is_tag: false,
                range: (Some(i), None),
            });
            trace(&mut tracks, Binx::new(idx));
            keep.insert(idx);
        }
    }
    let mapping: HashMap<_, _> = (0..tracks.all_branches.len())
        .filter(|i| keep.contains(i))
        .enumerate()
        .map(|(new, old)| (old, Binx::new(new)))
        .collect();
    for c in &mut tracks.commits {
        c.branch_trace = c
            .branch_trace
            .and_then(|i| mapping.get(&i.index()).copied());
    }
    tracks.all_branches = tracks
        .all_branches
        .into_iter()
        .enumerate()
        .filter_map(|(i, b)| keep.contains(&i).then_some(b))
        .collect();
    correct_fork_merges(&tracks.commits, &tracks.indices, &mut tracks.all_branches)?;
    assign_sources_targets(&tracks.commits, &tracks.indices, &mut tracks.all_branches);
    Ok(tracks)
}

fn cells(line: &str, sgr: &Regex) -> Result<Vec<Cell>, String> {
    let mut color = None;
    let mut result = vec![];
    let mut start = 0;
    for m in sgr.find_iter(line) {
        if m.start() > start {
            result.push(Cell {
                text: line[start..m.start()].into(),
                color,
            });
        }
        let code = &m.as_str()[2..m.as_str().len() - 1];
        color = if code == "0" || code.is_empty() {
            None
        } else if let Some(n) = code.strip_prefix("38;5;") {
            Some(n.parse::<u8>().map_err(|e| e.to_string())?)
        } else {
            return Err(format!("Unexpected engine color sequence: {code}"));
        };
        start = m.end();
    }
    if start < line.len() {
        result.push(Cell {
            text: line[start..].into(),
            color,
        });
    }
    Ok(result)
}

fn layout(req: Request) -> Result<Vec<Row>, String> {
    if req.version != 1 {
        return Err("Unsupported protocol version".into());
    }
    if req.commits.is_empty() {
        return Ok(vec![]);
    }
    let settings = settings(&req)?;
    let tracks = tracks(&req, &settings)?;
    let layout = layout_track_range(&tracks, 0..tracks.commits.len(), &settings)?;
    yansi::enable();
    let graph = print_graph_terminal(&settings, &tracks, &layout, &vec![1; tracks.commits.len()]);
    if graph.commit2line.len() != req.commits.len() {
        return Err("Engine omitted commits".into());
    }
    let sgr = Regex::new(r"\x1b\[[0-9;]*m").unwrap();
    req.commits
        .iter()
        .enumerate()
        .map(|(i, c)| {
            let start = graph.commit2line[i];
            let end = graph
                .commit2line
                .get(i + 1)
                .copied()
                .unwrap_or(graph.graph_lines.len());
            let lines = graph
                .graph_lines
                .get(start..end)
                .ok_or("Invalid engine row map")?
                .iter()
                .map(|l| cells(l, &sgr))
                .collect::<Result<_, _>>()?;
            Ok(Row {
                id: c.id.clone(),
                lines,
            })
        })
        .collect()
}

fn main() {
    // Catch upstream layout assertions: callers must always retain native Magit.
    std::panic::set_hook(Box::new(|_| {}));
    let result = std::panic::catch_unwind(|| {
        let mut input = String::new();
        io::stdin()
            .take(64 * 1024 * 1024)
            .read_to_string(&mut input)
            .map_err(|e| e.to_string())?;
        layout(serde_json::from_str(&input).map_err(|e| e.to_string())?)
    })
    .unwrap_or_else(|_| Err("Layout engine could not represent this graph".into()));
    let response = match result {
        Ok(rows) => Response {
            version: 1,
            status: "ok",
            rows,
            message: None,
        },
        Err(message) => Response {
            version: 1,
            status: "unsupported",
            rows: vec![],
            message: Some(message),
        },
    };
    println!(
        "{}",
        serde_json::to_string(&response).expect("serializable response")
    );
}
