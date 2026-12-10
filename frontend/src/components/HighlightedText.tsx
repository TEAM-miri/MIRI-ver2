import { Text, type StyleProp, type TextStyle } from 'react-native';

type Props = {
  sentence: string;
  highlight: string; // the word to color wherever it appears
  style?: StyleProp<TextStyle>;
  highlightStyle?: StyleProp<TextStyle>;
};

// Shows `sentence`, coloring every match of `highlight` (ignoring upper/lower case).
// If the word doesn't appear exactly (e.g. "run" in "he ran"), the sentence is shown plain.
export function HighlightedText({ sentence, highlight, style, highlightStyle }: Props) {
  const word = highlight.trim();
  if (word === '') return <Text style={style}>{sentence}</Text>;

  // Escape characters like "." or "?" so they're matched literally, not as regex symbols.
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Splitting with a (capture group) keeps the matches in the result:
  // "a cat sat" split by /(cat)/ → ["a ", "cat", " sat"]. Matches are at the odd positions.
  const parts = sentence.split(new RegExp(`(${escaped})`, 'gi'));

  return (
    <Text style={style}>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <Text key={index} style={highlightStyle}>
            {part}
          </Text>
        ) : (
          part
        ),
      )}
    </Text>
  );
}
